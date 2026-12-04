import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORY_ORDER, EXAMPLE_SOURCES, UNSAFE_STATIC_HOST_RE, canonicalChannelBaseKey, duplicateChannelsConflict, findMirroredPlaylistSlug, inferCategory, isCleanStaticStreamUrl, isLiveEventChannel, isQuarantinedStreamUrl, knownCatalogIdentity, parseM3U, resolveIndonesianStationIdentity, sanitizePlaylistUrlInput, stableId } from '../../lib/playlist.mjs';
import { DEFAULT_STREAM_SETTINGS, normalizeSettings, normalizeChannelQualities, normalizeQuality } from '../../lib/streaming.mjs';
import { fetchPlaylistViaBridge, hasCapableStreamRelay, isEncryptedOxygenStream } from './https-relay.js';
import { clearChannelHealthCache } from './channel-health.js';
import { isMissingApiResponse, isStaticHost, markStaticHost } from './runtime.js';

export const DEFAULT_SETTINGS = DEFAULT_STREAM_SETTINGS;

function readStorage(key, fallback) {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) : fallback; }
  catch { return fallback; }
}
const identity = value => value;
const asIds = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, 15000) : [];
const asHistory = value => Array.isArray(value) ? value.filter(item => item && typeof item.id === 'string' && Number.isFinite(item.at)).slice(0, 100) : [];

export function useStoredState(key, initial, normalize = identity) {
  const [value, setValue] = useState(() => normalize(readStorage(key, initial)));
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)); setStorageError(false); }
    catch { setStorageError(true); }
  }, [key, value]);
  return [value, setValue, storageError];
}

function decorateStaticChannels(channels) {
  return channels.map(channel => ({ ...channel, logoUrl: channel.logo || '' }));
}

export async function staticPlaylistApi(path, data = {}, signal, fetchImpl = globalThis.fetch) {
  if (path === '/api/playlist/file') {
    const { content, name, filename } = data;
    if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > 8 * 1024 * 1024) {
      throw new Error('Pilih file M3U/M3U8 berukuran maksimal 8 MB.');
    }
    const parsed = parseM3U(content);
    return {
      id: `pl-${stableId(content)}`,
      name: String(name || filename || 'Playlist lokal').slice(0, 100),
      filename: String(filename || 'playlist.m3u').slice(0, 200),
      url: '',
      type: 'file',
      channels: decorateStaticChannels(parsed.channels),
      skipped: parsed.skipped,
      updatedAt: Date.now(),
      enabled: true,
    };
  }
  if (path === '/api/playlist') {
    const { url: rawUrl, name } = data;
    const cleanedUrl = typeof rawUrl === 'string' ? sanitizePlaylistUrlInput(rawUrl) : '';
    if (!cleanedUrl) throw new Error('Masukkan URL playlist.');
    let parsedUrl;
    try { parsedUrl = new URL(cleanedUrl); } catch { throw new Error('Format URL playlist tidak valid.'); }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      throw new Error('Gunakan URL playlist HTTP atau HTTPS tanpa kredensial.');
    }
    const title = typeof name === 'string' ? name.trim().slice(0, 100) : '';
    let content;
    let finalUrl = parsedUrl.href;
    try {
      const fetched = await fetchPlaylistViaBridge(parsedUrl.href, { signal, fetchImpl });
      content = fetched.content;
      finalUrl = fetched.finalUrl || parsedUrl.href;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      if (error?.code === 'PLAYLIST_PROTECTED') throw error;
      throw new Error('Sumber playlist sedang tidak merespons atau membatasi akses. Periksa URL atau gunakan tab Unggah file / Tempel M3U.');
    }
    if (content.length > 12 * 1024 * 1024) throw new Error('Ukuran playlist melebihi batas 12 MB.');
    const parsed = parseM3U(content, { baseUrl: finalUrl, title: title || 'Siaran langsung' });
    return {
      id: `pl-${stableId(parsedUrl.href)}`,
      name: title || parsedUrl.hostname,
      url: parsedUrl.href,
      channels: decorateStaticChannels(parsed.channels),
      skipped: parsed.skipped,
      updatedAt: Date.now(),
      type: 'url',
      enabled: true,
    };
  }
  throw new Error('Fitur ini memerlukan mode server Tivora.');
}

export async function api(path, data, signal, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 35000);
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (isStaticHost()) return await staticPlaylistApi(path, data, controller.signal, fetchImpl);
    const response = await fetchImpl(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: controller.signal });
    if (isMissingApiResponse(response)) {
      markStaticHost();
      return await staticPlaylistApi(path, data, controller.signal, fetchImpl);
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Permintaan tidak berhasil. Coba lagi.');
    return result;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(signal?.aborted ? 'Permintaan dibatalkan.' : 'Sumber terlalu lama merespons. Coba lagi nanti.');
    if (error instanceof TypeError) throw new Error('Tidak dapat terhubung ke server aplikasi. Periksa koneksi Anda.');
    throw error;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', onAbort); }
}

const PRESET_PACK_STORAGE_KEY = 'tivora.preset-pack.v20';
const REQUIRED_PRESET_SOURCES = EXAMPLE_SOURCES.slice(0, 9);
const ALL_MIRRORED_BY_SLUG = new Map(EXAMPLE_SOURCES.map(item => [item.slug, item]));

function hydrateStoredChannel(channel, idx = 0) {
  const known = knownCatalogIdentity(channel.url);
  const group = known?.group || channel.group || channel.category || 'Hiburan';
  const name = resolveIndonesianStationIdentity(channel.name, {
    tvgId: channel.tvgId || '', logoUrl: channel.logo || channel.logoUrl || '',
    groupTitle: group, headers: channel.headers || {}, url: channel.url,
  });
  const category = known ? inferCategory(name, group, channel.url) : (channel.category || 'Hiburan');
  return {
    id: channel.id,
    name,
    url: channel.url,
    logo: known ? '' : (channel.logo || ''),
    logoUrl: known ? '' : (channel.logoUrl || channel.logo || ''),
    tvgId: known ? '' : (channel.tvgId || ''),
    group,
    category,
    quality: channel.quality || '',
    headers: channel.headers && typeof channel.headers === 'object' ? channel.headers : {},
    number: Number.isFinite(channel.number) ? channel.number : idx + 1,
    ...(!known && channel.eventStart ? { eventStart: channel.eventStart } : {}),
    ...(!known && channel.eventEnd ? { eventEnd: channel.eventEnd } : {}),
    ...(channel.identityConflict ? { identityConflict: true } : {}),
    ...(channel.providerTag ? { providerTag: channel.providerTag } : {}),
    ...(channel.streamKind ? { streamKind: channel.streamKind } : {}),
    ...(channel.drm ? { drm: channel.drm } : {}),
  };
}

function compactSourceForStorage(source) {
  return {
    ...source,
    syncing: false,
    channels: (source.channels || []).map(ch => {
      const compact = { id: ch.id, name: ch.name, url: ch.url, category: ch.category };
      if (ch.group && ch.group !== ch.category) compact.group = ch.group;
      if (ch.logo) compact.logo = ch.logo;
      if (ch.logoUrl && ch.logoUrl !== ch.logo) compact.logoUrl = ch.logoUrl;
      if (ch.tvgId) compact.tvgId = ch.tvgId;
      if (ch.quality) compact.quality = ch.quality;
      if (ch.headers && Object.keys(ch.headers).length > 0) compact.headers = ch.headers;
      if (ch.eventStart) compact.eventStart = ch.eventStart;
      if (ch.eventEnd) compact.eventEnd = ch.eventEnd;
      if (ch.identityConflict) compact.identityConflict = true;
      if (ch.providerTag) compact.providerTag = ch.providerTag;
      if (ch.streamKind) compact.streamKind = ch.streamKind;
      if (ch.drm) compact.drm = ch.drm;
      return compact;
    }),
  };
}

function sanitizeStoredChannelsForStatic(channels = []) {
  const hydrated = channels
    .filter(ch => ch && typeof ch.id === 'string' && typeof ch.name === 'string' && typeof ch.url === 'string')
    .map((ch, idx) => hydrateStoredChannel(ch, idx))
    .filter(ch => !isQuarantinedStreamUrl(ch.url));
  if (!isStaticHost()) return hydrated;
  return hydrated
    .filter(ch => isCleanStaticStreamUrl(ch.url))
    .map(ch => ({ ...ch, logo: '', logoUrl: '' }));
}

function buildSeedSource(candidate) {
  const href = new URL(sanitizePlaylistUrlInput(candidate.url)).href;
  return {
    id: `pl-${stableId(href)}`,
    name: candidate.name,
    url: href,
    type: 'url',
    enabled: true,
    syncing: true,
    lastError: '',
    channels: [],
    skipped: 0,
    updatedAt: Date.now(),
  };
}

export function useLibrary() {
  // Lazy initializer upgrades legacy external URLs to clean same-origin mirrors
  // and ensures all 6 default playlists populate with real channels.
  const [bootState] = useState(() => {
    try {
      localStorage.removeItem('tivora.preset-pack.v2');
      localStorage.removeItem('tivora.preset-pack.v3');
      localStorage.removeItem('tivora.preset-pack.v4');
      localStorage.removeItem('tivora.preset-pack.v5');
      localStorage.removeItem('tivora.preset-pack.v6');
      localStorage.removeItem('tivora.preset-pack.v7');
      localStorage.removeItem('tivora.preset-pack.v8');
      localStorage.removeItem('tivora.preset-pack.v9');
      localStorage.removeItem('tivora.preset-pack.v10');
      localStorage.removeItem('tivora.preset-pack.v11');
      localStorage.removeItem('tivora.preset-pack.v12');
      localStorage.removeItem('tivora.preset-pack.v13');
      localStorage.removeItem('tivora.preset-pack.v14');
    } catch {}
    const packApplied = readStorage(PRESET_PACK_STORAGE_KEY, null) === 'applied';
    if (!packApplied) clearChannelHealthCache();
    const rawStored = readStorage('tivora.playlists.v1', null);
    const rawList = Array.isArray(rawStored)
      ? rawStored
          .filter(source => source && typeof source.id === 'string' && typeof source.name === 'string' && Array.isArray(source.channels))
          .map(source => ({
            ...source,
            enabled: source.enabled !== false,
            updatedAt: Number.isFinite(Number(source.updatedAt)) && Number(source.updatedAt) > 0 ? Number(source.updatedAt) : Date.now(),
            syncing: false,
            channels: source.channels.filter(channel => channel && typeof channel.id === 'string' && typeof channel.name === 'string' && typeof channel.url === 'string'),
          }))
      : [];

    // Upgrade any stored source matching a mirrored slug to its clean canonical URL and sanitize all channels
    const migrated = [];
    const seenPresetSlugs = new Map();
    let upgradedLegacySource = false;

    for (const source of rawList) {
      const slug = source.type === 'url' && source.url ? findMirroredPlaylistSlug(source.url) : null;
      const preset = slug ? ALL_MIRRORED_BY_SLUG.get(slug) : null;
      if (preset) {
        const cleanHref = new URL(sanitizePlaylistUrlInput(preset.url)).href;
        const cleanId = `pl-${stableId(cleanHref)}`;
        const hasLegacyBrandName = /indihome/i.test(source.name || '');
        const urlChanged = source.url !== cleanHref || source.id !== cleanId || hasLegacyBrandName;
        if (urlChanged) upgradedLegacySource = true;
        const keptChannels = packApplied ? sanitizeStoredChannelsForStatic(source.channels) : [];
        const normalized = {
          ...source,
          id: cleanId,
          name: (urlChanged || !source.name) ? preset.name : source.name,
          url: cleanHref,
          channels: keptChannels,
          lastError: '',
          syncing: keptChannels.length === 0,
        };
        if (seenPresetSlugs.has(slug)) {
          const prevIdx = seenPresetSlugs.get(slug);
          if (migrated[prevIdx].channels.length === 0 && normalized.channels.length > 0) {
            migrated[prevIdx] = normalized;
          }
        } else {
          seenPresetSlugs.set(slug, migrated.length);
          migrated.push(normalized);
        }
      } else {
        const sanitizedChannels = sanitizeStoredChannelsForStatic(source.channels);
        if (isStaticHost() && source.type === 'url' && source.url) {
          try {
            const su = new URL(source.url);
            if (su.protocol !== 'https:' || UNSAFE_STATIC_HOST_RE.test(su.hostname)) {
              upgradedLegacySource = true;
              continue;
            }
          } catch {
            continue;
          }
        }
        migrated.push({ ...source, channels: sanitizedChannels });
      }
    }

    const hasEmptyPreset = REQUIRED_PRESET_SOURCES.some(candidate => {
      const idx = seenPresetSlugs.get(candidate.slug);
      return idx !== undefined && migrated[idx].channels.length === 0;
    });

    if (rawStored !== null && packApplied && !upgradedLegacySource && !hasEmptyPreset) {
      return { sources: migrated, needsPresetSync: false, forceFreshPresets: false };
    }

    const existingIds = new Set(migrated.map(item => item.id));
    const seeded = [...migrated];
    for (const candidate of REQUIRED_PRESET_SOURCES) {
      const seed = buildSeedSource(candidate);
      if (!existingIds.has(seed.id)) {
        seeded.push(seed);
        existingIds.add(seed.id);
      }
    }
    return { sources: seeded, needsPresetSync: true, forceFreshPresets: !packApplied };
  });

  const [sources, setSources] = useState(() => bootState.sources);
  const [initialized, setInitialized] = useState(true);
  const [loading, setLoading] = useState(() => bootState.sources.every(item => item.channels.length === 0));
  const [bootstrapError, setBootstrapError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [favorites, setFavorites, favoriteStorageError] = useStoredState('tivora.favorites.v1', [], asIds);
  const [history, setHistory, historyStorageError] = useStoredState('tivora.history.v1', [], asHistory);
  const [settings, setRawSettings, settingsStorageError] = useStoredState('tivora.settings.v1', DEFAULT_SETTINGS, normalizeSettings);
  const [channelQualities, setChannelQualities, qualityStorageError] = useStoredState('tivora.channel-qualities.v2', {}, normalizeChannelQualities);
  const [view, setView] = useStoredState('tivora.view.v1', 'grid', value => value === 'list' ? 'list' : 'grid');
  const [theme, setTheme] = useStoredState('tivora.theme.v1', 'dark', value => (value === 'light' || value === 'system' ? value : 'dark'));
  const [systemPrefersLight, setSystemPrefersLight] = useState(() => Boolean(globalThis.matchMedia?.('(prefers-color-scheme: light)')?.matches));
  const [liveSyncing, setLiveSyncing] = useState(false);
  const [lastLiveSyncAt, setLastLiveSyncAt] = useState(0);
  const liveSyncBusyRef = useRef(false);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const booted = useRef(false);

  useEffect(() => {
    const mq = globalThis.matchMedia?.('(prefers-color-scheme: light)');
    if (!mq) return undefined;
    const onChange = event => setSystemPrefersLight(Boolean(event.matches));
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const resolvedTheme = theme === 'system' ? (systemPrefersLight ? 'light' : 'dark') : theme;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = resolvedTheme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', resolvedTheme === 'light' ? '#f4f6f1' : '#121313');
  }, [resolvedTheme]);
  const setSettings = useCallback(updater => setRawSettings(previous => normalizeSettings(typeof updater === 'function' ? updater(previous) : updater)), [setRawSettings]);
  const setChannelQuality = useCallback((id, value) => {
    if (!/^ch-[a-z0-9-]{1,80}$/i.test(id)) return;
    setChannelQualities(previous => {
      const next = { ...previous };
      if (value === 'inherit') delete next[id];
      else next[id] = normalizeQuality(value);
      return next;
    });
  }, [setChannelQualities]);
  const applyGlobalQuality = useCallback((value, clearOverrides = true) => {
    setSettings(previous => ({ ...previous, quality: normalizeQuality(value) }));
    if (clearOverrides) setChannelQualities({});
  }, [setSettings, setChannelQualities]);

  const addSource = useCallback(source => {
    const cleanSource = { ...source, syncing: false, lastError: source.lastError || '' };
    setSources(previous => previous.some(item => item.id === cleanSource.id) ? previous.map(item => item.id === cleanSource.id ? cleanSource : item) : [...previous, cleanSource]);
    setInitialized(true); setBootstrapError('');
  }, []);

  const syncPresetBatch = useCallback(async (candidates, { fresh = false } = {}) => {
    const seeds = candidates.map(buildSeedSource);
    setSources(previous => {
      const byId = new Map(previous.map(item => [item.id, item]));
      const next = [...previous];
      for (const seed of seeds) {
        if (byId.has(seed.id)) {
          const idx = next.findIndex(item => item.id === seed.id);
          if (idx >= 0 && (fresh || next[idx].channels.length === 0)) {
            next[idx] = { ...next[idx], syncing: true, lastError: '' };
          }
        } else {
          next.push(seed);
        }
      }
      return next;
    });

    let cursor = 0;
    let added = 0;
    let totalChannels = 0;
    let lastError = null;

    const worker = async () => {
      while (cursor < candidates.length) {
        const index = cursor++;
        const candidate = candidates[index];
        const href = new URL(sanitizePlaylistUrlInput(candidate.url)).href;
        const targetId = `pl-${stableId(href)}`;
        try {
          const result = await api('/api/playlist', { name: candidate.name, url: href, fresh });
          added++;
          totalChannels += result.channels.length;
          setSources(previous => previous.map(item => (item.id === targetId ? { ...result, enabled: item.enabled ?? true, syncing: false, lastError: '' } : item)));
          setLoading(false);
          setBootstrapError('');
        } catch (error) {
          lastError = error;
          setSources(previous => previous.map(item => (item.id === targetId ? { ...item, syncing: false, lastError: error.message } : item)));
        }
      }
    };

    await Promise.all([worker(), worker()]);
    try {
      localStorage.setItem(PRESET_PACK_STORAGE_KEY, JSON.stringify('applied'));
      localStorage.removeItem('tivora.preset-pack.v15');
      localStorage.removeItem('tivora.preset-pack.v16');
      localStorage.removeItem('tivora.preset-pack.v17');
      localStorage.removeItem('tivora.preset-pack.v18');
    } catch {}
    return { added, total: candidates.length, totalChannels, lastError };
  }, []);

  const loadDefault = useCallback(async () => {
    setBootstrapError('');
    try {
      const outcome = await syncPresetBatch(REQUIRED_PRESET_SOURCES, { fresh: false });
      if (!outcome.added) {
        for (const fallbackCandidate of EXAMPLE_SOURCES.slice(6)) {
          try {
            addSource(await api('/api/playlist', fallbackCandidate));
            setLoading(false);
            return;
          } catch {}
        }
        if (outcome.lastError) setBootstrapError(outcome.lastError.message);
      }
    } finally {
      setLoading(false);
      setInitialized(true);
    }
  }, [syncPresetBatch, addSource]);

  const loadRecommendedPack = useCallback(async () => {
    return syncPresetBatch(EXAMPLE_SOURCES, { fresh: true });
  }, [syncPresetBatch]);

  useEffect(() => {
    if (!booted.current && bootState.needsPresetSync) {
      booted.current = true;
      const toSync = bootState.forceFreshPresets
        ? [
            ...REQUIRED_PRESET_SOURCES,
            ...EXAMPLE_SOURCES.slice(REQUIRED_PRESET_SOURCES.length).filter(candidate => {
              const id = `pl-${stableId(new URL(sanitizePlaylistUrlInput(candidate.url)).href)}`;
              return bootState.sources.some(item => item.id === id);
            }),
          ]
        : REQUIRED_PRESET_SOURCES.filter(candidate => {
            const id = `pl-${stableId(new URL(sanitizePlaylistUrlInput(candidate.url)).href)}`;
            const found = bootState.sources.find(item => item.id === id);
            return !found || found.channels.length === 0;
          });
      if (toSync.length) {
        syncPresetBatch(toSync, { fresh: Boolean(bootState.forceFreshPresets) }).finally(() => {
          setLoading(false);
          setInitialized(true);
        });
      } else {
        try { localStorage.setItem(PRESET_PACK_STORAGE_KEY, JSON.stringify('applied')); } catch {}
        setLoading(false);
      }
    }
  }, [bootState, syncPresetBatch]);

  useEffect(() => {
    if (!initialized) return;
    try {
      const persisted = sources.map(compactSourceForStorage);
      localStorage.setItem('tivora.playlists.v1', JSON.stringify(persisted));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [sources, initialized]);

  const channels = useMemo(() => {
    const map = new Map();
    const variantsById = new Map();
    const conflictingIds = new Set();
    const staticRuntime = isStaticHost();
    const staticWithoutCustomRelay = staticRuntime && !hasCapableStreamRelay();
    for (const source of sources.filter(item => item.enabled)) {
      const mirroredSlug = source.type === 'url' && source.url ? findMirroredPlaylistSlug(source.url) : null;
      const presetMeta = mirroredSlug ? ALL_MIRRORED_BY_SLUG.get(mirroredSlug) : null;
      const sourceRepoTag = presetMeta?.repoTag || '';
      for (const rawChannel of source.channels) {
        const channel = hydrateStoredChannel(rawChannel);
        if (isQuarantinedStreamUrl(channel.url)) continue;
        if (channel.identityConflict) { conflictingIds.add(channel.id); continue; }
        const cleanName = String(channel.name || '').replace(/^[,;]+\s*/, '').trim() || channel.name;
        const category = inferCategory(cleanName, channel.group || channel.category || '', channel.url || '');
        const incomingCandidate = { ...channel, name: cleanName, category };
        const channelRepoTag = channel.providerTag || sourceRepoTag;

        if (map.has(channel.id)) {
          const existing = map.get(channel.id);
          // The same URL (or a rare id collision) with conflicting labels is
          // not evidence for either label. Do not turn it into an event or a
          // backup just because another playlist calls it one.
          const variants = variantsById.get(channel.id) || [];
          const conflict = existing.url !== channel.url || variants.some(item => duplicateChannelsConflict(item, incomingCandidate));
          variants.push(incomingCandidate);
          if (conflict) {
            conflictingIds.add(channel.id);
            continue;
          }
          if (!existing.sourceIds.includes(source.id)) existing.sourceIds.push(source.id);
          if (!existing.sourceNames.includes(source.name)) existing.sourceNames.push(source.name);
          if (channelRepoTag && !existing.repoTags.includes(channelRepoTag)) existing.repoTags.push(channelRepoTag);
          if (!existing.providerTag && channelRepoTag) existing.providerTag = channelRepoTag;
          if (!existing.drm && channel.drm) existing.drm = channel.drm;
          if (!existing.streamKind && channel.streamKind) existing.streamKind = channel.streamKind;
          continue;
        }

        const logoUrl = staticRuntime && channel.logoUrl?.startsWith('/api/image') ? (channel.logo || '') : channel.logoUrl;
        variantsById.set(channel.id, [incomingCandidate]);
        map.set(channel.id, {
          ...channel,
          name: cleanName,
          logoUrl,
          category,
          ...(channelRepoTag && !channel.providerTag ? { providerTag: channelRepoTag } : {}),
          sourceIds: [source.id],
          sourceNames: [source.name],
          repoTags: channelRepoTag ? [channelRepoTag] : [],
          sourceName: source.name,
          sourceUpdatedAt: source.updatedAt,
          number: map.size + 1,
        });
      }
    }
    const list = [...map.values()].filter(channel => !conflictingIds.has(channel.id));
    if (!staticWithoutCustomRelay) return list;
    return list
      .sort((a, b) => {
        const aPenalty = (a.drm?.type === 'widevine' ? 4 : 0) + ((a.headers?.referer || a.headers?.origin) ? 2 : 0) + (/^http:\/\//i.test(a.url || '') ? 1 : 0);
        const bPenalty = (b.drm?.type === 'widevine' ? 4 : 0) + ((b.headers?.referer || b.headers?.origin) ? 2 : 0) + (/^http:\/\//i.test(b.url || '') ? 1 : 0);
        return aPenalty - bPenalty;
      })
      .map((item, idx) => ({ ...item, number: idx + 1 }));
  }, [sources]);
  const refreshSource = useCallback(async id => {
    const source = sources.find(item => item.id === id);
    if (!source || source.type !== 'url') throw new Error('Unggah ulang file untuk memperbarui playlist lokal.');
    try { const next = await api('/api/playlist', { url: source.url, name: source.name, fresh: true }); addSource({ ...next, enabled: source.enabled }); setLastLiveSyncAt(Date.now()); return next; }
    catch (error) { setSources(previous => previous.map(item => item.id === id ? { ...item, lastError: error.message } : item)); throw error; }
  }, [sources, addSource]);

  const syncLiveSources = useCallback(async ({ allEnabled = false } = {}) => {
    if (liveSyncBusyRef.current) return 0;
    const currentSources = sourcesRef.current.filter(item => item.enabled && item.type === 'url' && item.url);
    const targets = allEnabled
      ? currentSources
      : currentSources.filter(item => {
          const slug = findMirroredPlaylistSlug(item.url);
          if (slug) return slug === 'bonetv' || slug === 'geulistv' || slug === 'goblogtv' || slug === 'olahraga' || slug === 'utama';
          return /live|event|sport|olahraga|bola|match|bone|geulis|goblog/i.test(`${item.name} ${item.url}`)
            || item.channels?.some(ch => ch.category === 'Live Event' || ch.category === 'Sepak Bola');
        });
    if (!targets.length) return 0;
    liveSyncBusyRef.current = true;
    setLiveSyncing(true);
    let updatedCount = 0;
    try {
      for (const target of targets.slice(0, 6)) {
        try {
          const next = await api('/api/playlist', { url: target.url, name: target.name, fresh: true });
          updatedCount++;
          setSources(previous => previous.map(item => (
            item.id === target.id
              ? { ...next, enabled: item.enabled, syncing: false, lastError: '' }
              : item
          )));
        } catch {
          // Keep existing cached channels intact during background auto-sync
        }
      }
      if (updatedCount > 0) setLastLiveSyncAt(Date.now());
      return updatedCount;
    } finally {
      liveSyncBusyRef.current = false;
      setLiveSyncing(false);
    }
  }, []);

  // Automatic real-time background sync for Live Event & Sports sources
  useEffect(() => {
    if (loading) return undefined;
    const runIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncLiveSources().catch(() => {});
    };
    const intervalId = setInterval(runIfVisible, 60 * 1000);
    const onOnline = () => runIfVisible();
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && Date.now() - lastLiveSyncAt > 45 * 1000) {
        runIfVisible();
      }
    };
    globalThis.addEventListener?.('online', onOnline);
    globalThis.document?.addEventListener?.('visibilitychange', onVisible);
    return () => {
      clearInterval(intervalId);
      globalThis.removeEventListener?.('online', onOnline);
      globalThis.document?.addEventListener?.('visibilitychange', onVisible);
    };
  }, [loading, lastLiveSyncAt, syncLiveSources]);

  const toggleFavorite = useCallback(id => setFavorites(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]), [setFavorites]);
  const markWatched = useCallback(id => setHistory(previous => [{ id, at: Date.now() }, ...previous.filter(item => item.id !== id)].slice(0, 100)), [setHistory]);
  const removeSource = useCallback(id => setSources(previous => previous.filter(item => item.id !== id)), []);
  const toggleSource = useCallback(id => setSources(previous => previous.map(item => item.id === id ? { ...item, enabled: !item.enabled } : item)), []);
  return {
    sources, channels, loading, bootstrapError, loadDefault, loadRecommendedPack, addSource, refreshSource, removeSource, toggleSource,
    syncLiveSources, liveSyncing, lastLiveSyncAt,
    favorites, toggleFavorite, setFavorites, history, markWatched, setHistory, settings, setSettings,
    channelQualities, setChannelQuality, applyGlobalQuality,
    view, setView, theme, setTheme, resolvedTheme,
    storageError: storageError || favoriteStorageError || historyStorageError || qualityStorageError || settingsStorageError,
  };
}

export const categoryOrder = CATEGORY_ORDER;
export function sortRecommended(channels, statusMap = {}) {
  const recommendations = ['TVRI', 'Indosiar', 'RCTI', 'SCTV', 'GTV', 'Metro TV', 'MDTV', 'Moji', 'MNCTV', 'Trans TV', 'Trans7', 'ANTV', 'Kompas TV', 'TVOne', 'CNN Indonesia', 'CNBC Indonesia', 'iNews', 'RTV', 'BTV', 'Nusantara TV', 'DAAI TV', 'BRTV', 'UGTV', 'Berita Satu', 'Nat Geo', 'HBO', 'ESPN', 'CNN International', 'Discovery Channel', 'Cartoon Network'];
  const normalizedRecs = recommendations.map(canonicalChannelBaseKey);
  const staticWithoutCustomRelay = isStaticHost() && !hasCapableStreamRelay();

  // Pre-sort so browser-friendly streams (without Referer/Origin header locks) claim the primary recommended slot first
  const orderedInput = staticWithoutCustomRelay
    ? [...channels].sort((a, b) => {
        const aLocked = (a.drm?.type === 'widevine' ? 4 : 0) + (isEncryptedOxygenStream(a.url) ? 3 : 0) + (Boolean(a.headers?.referer || a.headers?.origin) ? 2 : 0) + (/^http:\/\//i.test(a.url || '') ? 1 : 0);
        const bLocked = (b.drm?.type === 'widevine' ? 4 : 0) + (isEncryptedOxygenStream(b.url) ? 3 : 0) + (Boolean(b.headers?.referer || b.headers?.origin) ? 2 : 0) + (/^http:\/\//i.test(b.url || '') ? 1 : 0);
        return aLocked - bLocked;
      })
    : channels;

  const seen = new Set();
  return orderedInput.map(channel => {
    const name = canonicalChannelBaseKey(channel.name);
    const index = normalizedRecs.indexOf(name);
    const lockedPenalty = staticWithoutCustomRelay
      ? ((channel.drm?.type === 'widevine' ? 25 : 0) + (isEncryptedOxygenStream(channel.url) ? 18 : 0) + ((channel.headers?.referer || channel.headers?.origin) ? 12 : 0))
      : 0;
    let rank = (index < 0 || seen.has(name) ? 100 : index) + lockedPenalty;
    const health = statusMap[channel.id];
    if (health === 'online') rank -= 40;
    else if (health === 'offline') rank += 250;
    seen.add(name);
    return { channel, rank };
  }).sort((a, b) => a.rank - b.rank).map(item => item.channel);
}
export function timeAgo(timestamp) {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric) || numeric <= 0) return 'Baru saja';
  const minutes = Math.max(0, Math.floor((Date.now() - numeric) / 60000));
  if (minutes < 1) return 'Baru saja';
  if (minutes < 60) return `${minutes} menit lalu`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} jam lalu`;
  try {
    return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short' }).format(numeric);
  } catch {
    return 'Baru saja';
  }
}
