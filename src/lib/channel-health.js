import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCleanStaticStreamUrl } from '../../lib/playlist.mjs';
import { hasBackgroundProbeRelay, hasCapableStreamRelay, isEncryptedOxygenStream, probeStreamViaBridge } from './https-relay.js';
import { isMissingApiResponse, isStaticHost, markStaticHost } from './runtime.js';

// Cache status lebih panjang: setiap probe memakai kuota relay, dan status
// sebuah channel jarang berubah dalam hitungan menit. Tombol "Periksa ulang"
// tetap memaksa pemeriksaan segar saat pengguna memintanya.
const ONLINE_TTL_MS = 4 * 60 * 1000;
const OFFLINE_TTL_MS = 150 * 1000;
const MAX_CACHE_ENTRIES = 800;
const healthCache = new Map();

function pruneHealthCache() {
  if (healthCache.size <= MAX_CACHE_ENTRIES) return;
  const overflow = healthCache.size - MAX_CACHE_ENTRIES;
  let removed = 0;
  for (const key of healthCache.keys()) {
    healthCache.delete(key);
    removed++;
    if (removed >= overflow) break;
  }
}

export function evaluateChannelPlayability(channel) {
  if (!channel || !channel.url) return 'offline';
  if (isStaticHost()) {
    if (channel.drm?.type === 'widevine') return 'offline';
    const hasLockedHeaders = Boolean(channel.headers?.referer || channel.headers?.origin || channel.headers?.['user-agent']);
    const hasRelay = hasCapableStreamRelay();
    if (hasLockedHeaders && !hasRelay) return 'offline';
    if (!hasRelay && isEncryptedOxygenStream(channel.url)) return 'offline';
    if (!hasRelay && !isCleanStaticStreamUrl(channel.url)) return 'offline';
  }
  return null;
}

export function healthCacheTtl(status = 'offline') {
  return status === 'online' ? ONLINE_TTL_MS : OFFLINE_TTL_MS;
}

export function getCachedChannelHealth(channelId, now = Date.now()) {
  const entry = healthCache.get(channelId);
  if (!entry) return null;
  const ttl = healthCacheTtl(entry.status);
  if (now - entry.checkedAt > ttl) {
    healthCache.delete(channelId);
    return null;
  }
  return entry.status;
}

export function setCachedChannelHealth(channelId, status, now = Date.now()) {
  if (!channelId || !['online', 'offline', 'unknown'].includes(status)) return;
  if (healthCache.has(channelId)) healthCache.delete(channelId);
  healthCache.set(channelId, { status, checkedAt: now });
  pruneHealthCache();
}

export function clearChannelHealthCache() {
  healthCache.clear();
}

export async function probeChannelBatch(channels, { signal, fetchImpl = globalThis.fetch, concurrency = 4, onProgress, allowGateways = hasBackgroundProbeRelay() } = {}) {
  const valid = (channels || []).filter(item => item?.id);
  if (!valid.length) return {};

  const immediate = {};
  const networkTargets = [];
  for (const item of valid) {
    const preflight = evaluateChannelPlayability(item);
    if (preflight) {
      immediate[item.id] = preflight;
      setCachedChannelHealth(item.id, preflight);
    } else {
      networkTargets.push(item);
    }
  }
  if (Object.keys(immediate).length) onProgress?.({ ...immediate });
  if (!networkTargets.length) return immediate;

  let browserTargets = networkTargets;
  const results = { ...immediate };

  if (!isStaticHost()) {
    try {
      const targetSlice = networkTargets.slice(0, 24);
      const response = await fetchImpl('/api/probe', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tivora-client': 'web' },
        body: JSON.stringify({
          channels: targetSlice.map(item => ({ id: item.id, url: item.url, headers: item.headers || {} })),
        }),
        signal,
      });
      if (isMissingApiResponse(response)) {
        markStaticHost();
      } else if (response.ok) {
        const payload = await response.json();
        const serverResults = payload?.results || {};
        const blockedSet = new Set(Array.isArray(payload?.networkBlockedIds) ? payload.networkBlockedIds : []);
        const fallbackCandidates = [];
        const serverPatch = {};

        for (const item of targetSlice) {
          const st = serverResults[item.id];
          const canBrowserVerify = /^https:\/\//i.test(item.url || '')
            && !(item.headers?.referer || item.headers?.origin || item.headers?.['user-agent'])
            && item.drm?.type !== 'widevine';
          if (st === 'offline' && blockedSet.has(item.id) && canBrowserVerify) {
            fallbackCandidates.push(item);
          } else if (st) {
            results[item.id] = st;
            serverPatch[item.id] = st;
            setCachedChannelHealth(item.id, st);
          }
        }
        if (Object.keys(serverPatch).length) onProgress?.({ ...results });
        if (!fallbackCandidates.length) return results;
        browserTargets = fallbackCandidates;
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }

  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, browserTargets.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < browserTargets.length) {
      if (signal?.aborted) return;
      const target = browserTargets[cursor++];
      const status = await probeStreamViaBridge(target.url, {
        signal,
        fetchImpl,
        allowGateways,
        upstreamHeaders: target.headers || null,
      });
      if (signal?.aborted) return;
      const resolved = status === 'online' ? 'online' : status === 'unknown' ? 'unknown' : 'offline';
      results[target.id] = resolved;
      setCachedChannelHealth(target.id, resolved);
      onProgress?.({ [target.id]: resolved });
    }
  });

  await Promise.all(workers);
  return results;
}

export function useChannelHealth(visibleChannels = [], { realtimeFast = false, paused = false, probeLimit = 28, bootDelay = 850, networkDisabled = false } = {}) {
  const [statuses, setStatuses] = useState({});
  const [probing, setProbing] = useState(false);
  const [scanProgress, setScanProgress] = useState({ active: false, scanned: 0, total: 0, online: 0, offline: 0 });
  const abortRef = useRef(null);
  const scanAbortRef = useRef(null);
  const bootReadyRef = useRef(false);
  const [bootReady, setBootReady] = useState(false);

  useEffect(() => {
    if (bootReadyRef.current) return undefined;
    const timer = setTimeout(() => {
      bootReadyRef.current = true;
      setBootReady(true);
    }, Math.max(300, Number(bootDelay) || 850));
    return () => clearTimeout(timer);
  }, [bootDelay]);

  const visibleSignature = useMemo(
    () => (visibleChannels || []).slice(0, 36).map(item => item.id).join(','),
    [visibleChannels],
  );

  const syncPreflightAndCache = useCallback((list) => {
    if (!list?.length) return [];
    const patch = {};
    const missing = [];
    for (const ch of list) {
      if (!ch?.id) continue;
      const preflight = evaluateChannelPlayability(ch);
      if (preflight) {
        setCachedChannelHealth(ch.id, preflight);
        patch[ch.id] = preflight;
        continue;
      }
      const cached = getCachedChannelHealth(ch.id);
      if (cached) {
        patch[ch.id] = cached;
      } else {
        missing.push(ch);
      }
    }
    if (Object.keys(patch).length) {
      setStatuses(prev => {
        let changed = false;
        for (const [id, st] of Object.entries(patch)) {
          if (prev[id] !== st) { changed = true; break; }
        }
        return changed ? { ...prev, ...patch } : prev;
      });
    }
    return missing;
  }, []);

  const runProbeForList = useCallback((targets, { force = false, allowRelay = false } = {}) => {
    // Ponsel tidak perlu memeriksa 28 sumber sekaligus: setiap probe memakai
    // koneksi relay dan mengembalikan satu setState. Batas kecil + penggabungan
    // hasil menjaga daftar channel tetap responsif saat digulir.
    const candidates = (targets || []).filter(item => item?.id).slice(0, Math.max(4, Number(probeLimit) || 28));
    if (!candidates.length) return undefined;

    if (force) {
      for (const ch of candidates) healthCache.delete(ch.id);
    }

    const networkTargets = syncPreflightAndCache(candidates);
    if (!networkTargets.length) {
      setProbing(false);
      return undefined;
    }
    // Koneksi hemat data / 2G: cukup pakai hasil preflight dan cache lokal,
    // jangan membanjiri relay dengan probe yang memperlambat daftar channel.
    if (networkDisabled) {
      setProbing(false);
      return undefined;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setProbing(true);
    setStatuses(prev => {
      const next = { ...prev };
      for (const ch of networkTargets) {
        if (!next[ch.id] || force) next[ch.id] = 'checking';
      }
      return next;
    });

    // Gabungkan hasil probe: satu setState per ±300 ms, bukan satu per channel.
    // Tanpa ini, 28 probe memicu 28 render ulang katalog penuh di ponsel.
    let pending = null;
    let flushTimer = null;
    const flush = () => {
      flushTimer = null;
      if (!pending) return;
      const patch = pending;
      pending = null;
      setStatuses(prev => {
        let changed = false;
        for (const [id, status] of Object.entries(patch)) {
          if (prev[id] !== status) { changed = true; break; }
        }
        return changed ? { ...prev, ...patch } : prev;
      });
    };
    const queueProgress = partial => {
      pending = pending ? { ...pending, ...partial } : { ...partial };
      if (!flushTimer) flushTimer = setTimeout(flush, 300);
    };

    probeChannelBatch(networkTargets, {
      signal: controller.signal,
      concurrency: 3,
      allowGateways: allowRelay ? hasCapableStreamRelay() : hasBackgroundProbeRelay(),
      onProgress: queueProgress,
    })
      .catch(() => {})
      .finally(() => {
        if (flushTimer) clearTimeout(flushTimer);
        flush();
        if (abortRef.current === controller) setProbing(false);
      });

    return () => {
      if (flushTimer) clearTimeout(flushTimer);
      controller.abort();
    };
  }, [syncPreflightAndCache, probeLimit, networkDisabled]);

  // Synchronous preflight + cache hydration immediately on list change
  useEffect(() => {
    syncPreflightAndCache((visibleChannels || []).slice(0, 48));
  }, [visibleSignature, syncPreflightAndCache]);

  // Idle-deferred real-time network probe for visible channels
  useEffect(() => {
    if (!bootReady || paused) return undefined;
    const cleanup = runProbeForList((visibleChannels || []).slice(0, 28));
    return () => cleanup?.();
  }, [bootReady, paused, visibleSignature, runProbeForList]);

  // Real-time periodic re-verification while page is visible + on reconnect
  useEffect(() => {
    if (!bootReady || paused) return undefined;
    const intervalMs = realtimeFast ? 45 * 1000 : 65 * 1000;
    // Tanpa `force`: hanya channel yang cache-nya kedaluwarsa yang diprobe,
    // sehingga ribuan channel tidak membanjiri relay setiap menit.
    const refreshIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      runProbeForList((visibleChannels || []).slice(0, Math.min(16, probeLimit)));
    };
    const intervalId = setInterval(refreshIfVisible, intervalMs);
    const onOnline = () => refreshIfVisible();
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        runProbeForList((visibleChannels || []).slice(0, 16));
      }
    };
    globalThis.addEventListener?.('online', onOnline);
    globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
    return () => {
      clearInterval(intervalId);
      globalThis.removeEventListener?.('online', onOnline);
      globalThis.document?.removeEventListener?.('visibilitychange', onVisibility);
    };
  }, [bootReady, realtimeFast, visibleSignature, runProbeForList, probeLimit]);

  useEffect(() => () => {
    abortRef.current?.abort();
    scanAbortRef.current?.abort();
  }, []);

  const markChannelStatus = useCallback((channelId, status) => {
    if (!channelId) return;
    setCachedChannelHealth(channelId, status);
    setStatuses(prev => (prev[channelId] === status ? prev : { ...prev, [channelId]: status }));
  }, []);

  const recheckChannels = useCallback((channelsToCheck = visibleChannels) => {
    const targets = (channelsToCheck || []).slice(0, 28);
    if (!targets.length) return;
    runProbeForList(targets, { force: true, allowRelay: true });
  }, [visibleChannels, runProbeForList]);

  const stopBatchScan = useCallback(() => {
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setScanProgress(prev => (prev.active ? { ...prev, active: false } : prev));
  }, []);

  const startBatchScan = useCallback(async (channelsToScan = visibleChannels) => {
    const targets = (channelsToScan || []).filter(item => item?.id).slice(0, 96);
    if (!targets.length) return { online: 0, offline: 0 };

    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    let scanned = 0;
    let online = 0;
    let offline = 0;
    setScanProgress({ active: true, scanned: 0, total: targets.length, online: 0, offline: 0 });

    const chunkSize = 12;
    try {
      for (let i = 0; i < targets.length; i += chunkSize) {
        if (controller.signal.aborted) break;
        const slice = targets.slice(i, i + chunkSize);
        for (const ch of slice) healthCache.delete(ch.id);
        setStatuses(prev => {
          const next = { ...prev };
          for (const ch of slice) next[ch.id] = 'checking';
          return next;
        });
        await probeChannelBatch(slice, {
          signal: controller.signal,
          concurrency: 4,
          allowGateways: hasCapableStreamRelay(),
          onProgress: partial => {
            setStatuses(prev => ({ ...prev, ...partial }));
            for (const st of Object.values(partial)) {
              scanned++;
              if (st === 'online') online++;
              else if (st === 'offline') offline++;
            }
            setScanProgress({ active: true, scanned, total: targets.length, online, offline });
          },
        });
      }
    } catch {} finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
        setScanProgress(prev => ({ ...prev, active: false }));
      }
    }
    return { online, offline };
  }, [visibleChannels]);

  const recheckSingleChannel = useCallback(async (channel) => {
    if (!channel?.id) return 'offline';
    healthCache.delete(channel.id);
    const preflight = evaluateChannelPlayability(channel);
    if (preflight) {
      markChannelStatus(channel.id, preflight);
      return preflight;
    }
    setStatuses(prev => ({ ...prev, [channel.id]: 'checking' }));
    const res = await probeChannelBatch([channel], { concurrency: 1, allowGateways: hasCapableStreamRelay() });
    const next = res[channel.id] || 'unknown';
    setStatuses(prev => ({ ...prev, [channel.id]: next }));
    return next;
  }, [markChannelStatus]);

  const probeTargetsQuietly = useCallback(async (targets = []) => {
    const candidates = (targets || []).filter(item => item?.id).slice(0, 8);
    if (!candidates.length) return;
    const networkTargets = syncPreflightAndCache(candidates);
    if (!networkTargets.length) return;
    setStatuses(prev => {
      const next = { ...prev };
      for (const ch of networkTargets) {
        if (!next[ch.id]) next[ch.id] = 'checking';
      }
      return next;
    });
    await probeChannelBatch(networkTargets, {
      concurrency: 3,
      allowGateways: hasCapableStreamRelay(),
      onProgress: partial => {
        setStatuses(prev => ({ ...prev, ...partial }));
      },
    }).catch(() => {});
  }, [syncPreflightAndCache]);

  return { statuses, probing, scanProgress, startBatchScan, stopBatchScan, markChannelStatus, recheckChannels, recheckSingleChannel, probeTargetsQuietly };
}
