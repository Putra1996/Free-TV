import { useCallback, useEffect, useRef, useState } from 'react';
import { probeStreamViaBridge } from './https-relay.js';
import { isMissingApiResponse, isStaticHost, markStaticHost } from './runtime.js';

const HEALTH_TTL_MS = 5 * 60 * 1000;
const healthCache = new Map();

export function getCachedChannelHealth(id) {
  const entry = healthCache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.at > HEALTH_TTL_MS) {
    healthCache.delete(id);
    return null;
  }
  return entry.status;
}

export async function probeChannelBatch(channels, { signal, fetchImpl = globalThis.fetch, fresh = false } = {}) {
  if (!channels.length) return {};
  if (!isStaticHost()) {
    try {
      const response = await fetchImpl('/api/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channels: channels.map(ch => ({ id: ch.id, url: ch.url, headers: ch.headers || {}, fresh })),
        }),
        signal,
      });
      if (isMissingApiResponse(response)) {
        markStaticHost();
      } else if (response.ok) {
        const data = await response.json();
        return data?.results || {};
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }

  const results = {};
  let cursor = 0;
  const concurrency = Math.min(2, channels.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < channels.length) {
      if (signal?.aborted) return;
      const item = channels[cursor++];
      if (!item) continue;
      results[item.id] = await probeStreamViaBridge(item.url, { signal, fetchImpl });
    }
  });
  await Promise.all(workers);
  return results;
}

export function useChannelHealth(visibleChannels = []) {
  const [statuses, setStatuses] = useState(() => {
    const initial = {};
    for (const [id, entry] of healthCache) {
      if (Date.now() - entry.at <= HEALTH_TTL_MS && entry.status !== 'unknown') initial[id] = entry.status;
    }
    return initial;
  });
  const [probing, setProbing] = useState(false);
  const inFlightIds = useRef(new Set());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const markChannelStatus = useCallback((channelId, status) => {
    if (!channelId || !['online', 'offline'].includes(status)) return;
    healthCache.set(channelId, { status, at: Date.now() });
    inFlightIds.current.delete(channelId);
    setStatuses(prev => (prev[channelId] === status ? prev : { ...prev, [channelId]: status }));
  }, []);

  const runProbe = useCallback(async (targets, fresh = false) => {
    const unique = [];
    const seen = new Set();
    const maxProbeTargets = isStaticHost() ? 18 : 48;
    for (const ch of targets) {
      if (!ch?.id || !ch?.url || seen.has(ch.id)) continue;
      seen.add(ch.id);
      if (!fresh && getCachedChannelHealth(ch.id)) continue;
      if (inFlightIds.current.has(ch.id)) continue;
      unique.push(ch);
      if (unique.length >= maxProbeTargets) break;
    }
    if (!unique.length) return;

    for (const ch of unique) inFlightIds.current.add(ch.id);
    setStatuses(prev => {
      const next = { ...prev };
      for (const ch of unique) next[ch.id] = 'checking';
      return next;
    });
    setProbing(true);

    try {
      const chunkSize = isStaticHost() ? 8 : 12;
      for (let i = 0; i < unique.length; i += chunkSize) {
        if (!mounted.current) break;
        const batch = unique.slice(i, i + chunkSize);
        const batchResults = await probeChannelBatch(batch, { fresh });
        if (!mounted.current) break;
        setStatuses(prev => {
          const next = { ...prev };
          for (const ch of batch) {
            const resolved = batchResults[ch.id] || 'offline';
            healthCache.set(ch.id, { status: resolved, at: Date.now() });
            inFlightIds.current.delete(ch.id);
            if (resolved === 'unknown') delete next[ch.id];
            else next[ch.id] = resolved;
          }
          return next;
        });
      }
    } finally {
      for (const ch of unique) inFlightIds.current.delete(ch.id);
      if (mounted.current) setProbing(false);
    }
  }, []);

  useEffect(() => {
    if (!visibleChannels.length || isStaticHost()) return undefined;
    const timer = setTimeout(() => {
      runProbe(visibleChannels, false).catch(() => {});
    }, 220);
    return () => clearTimeout(timer);
  }, [visibleChannels, runProbe]);

  const recheckChannels = useCallback(channelsToCheck => {
    for (const ch of channelsToCheck || []) {
      if (ch?.id) healthCache.delete(ch.id);
    }
    runProbe(channelsToCheck || [], true).catch(() => {});
  }, [runProbe]);

  return { statuses, probing, markChannelStatus, recheckChannels };
}
