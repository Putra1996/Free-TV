import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORY_ORDER, COMMUNITY_EVENT_SOURCE, RBTV_EVENT_SOURCE, EXAMPLE_SOURCES, UNSAFE_STATIC_HOST_RE, canonicalChannelBaseKey, carryForwardCommunityEventDates, communityEventChannelId, curateCommunityEventChannels, duplicateChannelsConflict, findMirroredPlaylistSlug, inferCategory, isCleanStaticStreamUrl, isCommunityEventSource, isLiveEventChannel, isQuarantinedStreamUrl, isUnverifiableEventListing, knownCatalogIdentity, parseM3U, resolveIndonesianStationIdentity, sanitizePlaylistUrlInput, stableId } from '../../lib/playlist.mjs';
import { DEFAULT_STREAM_SETTINGS, normalizeSettings, normalizeChannelQualities, normalizeQuality } from '../../lib/streaming.mjs';
import { fetchPlaylistViaBridge, hasCapableStreamRelay, isEncryptedOxygenStream } from './https-relay.js';
import { clearChannelHealthCache } from './channel-health.js';
import { assetUrl, isMissingApiResponse, isStaticHost, markStaticHost } from './runtime.js';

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

// Katalog pra-parse: public/katalog/<slug>.json dibuat oleh
// scripts/build-catalog-json.mjs. Membacanya jauh lebih murah daripada
// mengunduh M3U lalu memanggil parseM3U() di thread utama ponsel.
const catalogIndexCache = new Map();

export async function fetchCatalogIndex(slug, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (!slug) return null;
  const cached = catalogIndexCache.get(slug);
  if (cached) return cached;
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  try {
    const origin = globalThis.location?.origin || 'https://putra1996.github.io';
    const response = await doFetch(new URL(assetUrl(`katalog/${slug}.json`), origin).href, {
      method: 'GET', cache: 'default', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
    });
    if (!response?.ok) return null;
    const payload = await response.json();
    if (payload?.v !== 1 || !Array.isArray(payload.channels) || !payload.channels.length) return null;
    const result = {
      skipped: Number(payload.skipped) || 0,
      channels: payload.channels.map((channel, index) => ({
        ...channel,
        logoUrl: channel.logoUrl || channel.logo || '',
        headers: channel.headers || {},
        number: channel.number || index + 1,
      })),
    };
    catalogIndexCache.set(slug, result);
    return result;
  } catch {
    return null;
  }
}

function curateCommunitySource(source) {
  if (!isCommunityEventSource(source?.url)) return source;
  const original = Array.isArray(source.channels) ? source.channels : [];
  const channels = curateCommunityEventChannels(original);
  return { ...source, channels, skipped: (Number(source.skipped) || 0) + original.length - channels.length };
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
    const mirrorSlug = findMirroredPlaylistSlug(parsedUrl.href);
    if (mirrorSlug && !data.fresh) {
      const index = await fetchCatalogIndex(mirrorSlug, { fetchImpl, signal });
      if (index) {
        return curateCommunitySource({
          id: `pl-${stableId(parsedUrl.href)}`,
          name: title || parsedUrl.hostname,
          url: parsedUrl.href,
          type: 'url',
          enabled: true,
          skipped: index.skipped,
          updatedAt: Date.now(),
          channels: decorateStaticChannels(index.channels),
        });
      }
    }
    let content;
    let finalUrl = parsedUrl.href;
    try {
      const fetched = await fetchPlaylistViaBridge(parsedUrl.href, { signal, fetchImpl });
      content = fetched.content;
      finalUrl = fetched.finalUrl || parsedUrl.href;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      if (error?.code === 'PLAYLIST_PROTECTED') throw error;
      throw new Error('Sumber tidak merespons. Periksa URL atau pakai tab Unggah file / Tempel M3U.');
    }
    if (content.length > 12 * 1024 * 1024) throw new Error('Ukuran playlist melebihi batas 12 MB.');
    const parsed = parseM3U(content, { baseUrl: finalUrl, title: title || 'Siaran langsung' });
    return curateCommunitySource({
      id: `pl-${stableId(parsedUrl.href)}`,
      name: title || parsedUrl.hostname,
      url: parsedUrl.href,
      channels: decorateStaticChannels(parsed.channels),
      skipped: parsed.skipped,
      updatedAt: Date.now(),
      type: 'url',
      enabled: true,
    });
  }
  throw new Error('Fitur ini memerlukan mode server Putra.');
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
    return curateCommunitySource(result);
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(signal?.aborted ? 'Permintaan dibatalkan.' : 'Sumber terlalu lama merespons. Coba lagi nanti.');
    if (error instanceof TypeError) throw new Error('Tidak dapat terhubung ke server aplikasi. Periksa koneksi Anda.');
    throw error;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', onAbort); }
}

const PRESET_PACK_STORAGE_KEY = 'tivora.preset-pack.v22';
const COMMUNITY_EVENT_MIGRATION_KEY = 'tivora.community-events.v1';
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

// Penyimpanan perangkat tidak ikut berubah saat katalog diperbarui; host mati
// (SCTV cdn3-reg2) diperbaiki ke penggantinya di sini.
const repairStoredUrl = url => String(url || '').replaceAll('cdn3-reg2.mm', 'cdn2-reg2.mm');

function sanitizeStoredChannelsForStatic(channels = []) {
  const hydrated = channels
    .filter(ch => ch && typeof ch.id === 'string' && typeof ch.name === 'string' && typeof ch.url === 'string')
    .map((ch, idx) => ({ ...hydrateStoredChannel(ch, idx), url: repairStoredUrl(ch.url) }))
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

function seedCommunityEventSource(sources) {
  const communitySources = [COMMUNITY_EVENT_SOURCE, RBTV_EVENT_SOURCE];
  const hasEnabledBone = sources.some(source => source.enabled && source.type === 'url' && findMirroredPlaylistSlug(source.url) === 'bonetv');
  const alreadyOffered = readStorage(COMMUNITY_EVENT_MIGRATION_KEY, null) === 'applied';

  // Seed missing community sources when Bone TV is enabled and migration not yet applied
  if (!alreadyOffered && hasEnabledBone) {
    for (const candidate of communitySources) {
      const exists = sources.some(source => source.type === 'url' && isCommunityEventSource(source.url) && source.url === candidate.url);
      if (!exists) {
        sources.push(buildSeedSource(candidate));
      }
    }
  }

  // Return all community sources that need sync
  const needsSync = [];
  for (const source of sources.filter(item => item.type === 'url' && isCommunityEventSource(item.url))) {
    const age = Date.now() - Number(source.updatedAt || 0);
    if (source.enabled && (!source.channels.length || age > 60_000 || age < -60_000)) {
      needsSync.push({ id: source.id, name: source.name, url: source.url });
    }
  }

  return needsSync.length ? needsSync : null;
}

// Serialisasi 1,6 MB daftar kanal memblokir main thread ±30–200 ms. Setelah
// jeda tenang, pekerjaan itu dijadwalkan saat browser idle agar tidak menabrak
// input pengguna atau animasi.
function scheduleIdle(callback) {
  const idle = globalThis.requestIdleCallback;
  if (typeof idle === 'function') idle(callback, { timeout: 2000 });
  else setTimeout(callback, 0);
}

const EMPTY_BOOT_STATE = { sources: [], needsPresetSync: false, forceFreshPresets: false, needsCommunitySync: null };

// Pekerjaan boot yang berat: membaca hingga 1,6 MB JSON dari localStorage,
// memigrasikan sumber, dan menghidrasi ribuan kanal. Fungsi ini sengaja dipanggil
// dari useEffect (setelah paint pertama), bukan dari initializer useState, supaya
// hero — elemen LCP — tidak menunggu pekerjaan tersebut selesai.
function computeBootState() {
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
      localStorage.removeItem('tivora.preset-pack.v19');
      localStorage.removeItem('tivora.preset-pack.v20');
      localStorage.removeItem('tivora.preset-pack.v21');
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
            updatedAt: Number.isFinite(Number(source.updatedAt)) && Number(source.updatedAt) > 0
              ? Number(source.updatedAt)
              : (isCommunityEventSource(source.url) ? 0 : Date.now()),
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
        // Bersihkan sisa regresi 11 Des 2026: sumber ini pernah ikut ter-seed
        // otomatis dan membanjiri jalur relay/health sehingga SCTV gagal main.
        if (source.type === 'url' && String(source.url || '').includes('/api/monyetpro')) {
          upgradedLegacySource = true;
          continue;
        }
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
        migrated.push(curateCommunitySource({ ...source, channels: sanitizedChannels }));
      }
    }

    const hasEmptyPreset = REQUIRED_PRESET_SOURCES.some(candidate => {
      const idx = seenPresetSlugs.get(candidate.slug);
      return idx !== undefined && migrated[idx].channels.length === 0;
    });

    if (rawStored !== null && packApplied && !upgradedLegacySource && !hasEmptyPreset) {
      const needsCommunitySync = seedCommunityEventSource(migrated);
      return { sources: migrated, needsPresetSync: false, forceFreshPresets: false, needsCommunitySync };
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
    const needsCommunitySync = seedCommunityEventSource(seeded);
    return { sources: seeded, needsPresetSync: true, forceFreshPresets: !packApplied, needsCommunitySync };
}

export function useLibrary() {
  // Dimulai dari keadaan kosong: render pertama hanya menyiapkan kerangka
  // (hero, navigasi, skeleton). Data tersimpan baru dibaca di effect di bawah,
  // setelah browser sempat melukis layar.
  const [bootState, setBootState] = useState(EMPTY_BOOT_STATE);
  const [sources, setSources] = useState(() => EMPTY_BOOT_STATE.sources);
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    // Satu-satunya tempat pekerjaan boot berat dijalankan. startTransition
    // menjaga render kerangka tetap bisa diinterupsi, dan pembacaan localStorage
    // yang gagal (mode privat/korup) tidak membuat halaman putih.
    let boot;
    try {
      boot = computeBootState();
    } catch {
      boot = { ...EMPTY_BOOT_STATE, needsPresetSync: true, forceFreshPresets: true };
    }
    persistedSourcesRef.current = boot.sources;
    startTransition(() => {
      setBootState(boot);
      setSources(boot.sources);
      setInitialized(true);
      setLoading(boot.sources.every(item => item.channels.length === 0));
    });
  }, []);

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
  const liveSyncCursorRef = useRef(0);
  const sourceSyncGenerationRef = useRef(new Map());
  // Sumber yang isinya sudah sama dengan yang ada di localStorage: menulis
  // ulang 1,6 MB pada setiap kunjungan hanya membuang CPU.
  const persistedSourcesRef = useRef(null);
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

  const beginSourceSync = useCallback(id => {
    const next = (sourceSyncGenerationRef.current.get(id) || 0) + 1;
    sourceSyncGenerationRef.current.set(id, next);
    return next;
  }, []);
  const isCurrentSourceSync = useCallback((id, generation) => sourceSyncGenerationRef.current.get(id) === generation, []);

  const addSource = useCallback(source => {
    // A manual import replaces any older in-flight refresh for this source.
    beginSourceSync(source.id);
    const cleanSource = { ...source, syncing: false, lastError: source.lastError || '' };
    setSources(previous => previous.some(item => item.id === cleanSource.id) ? previous.map(item => item.id === cleanSource.id ? cleanSource : item) : [...previous, cleanSource]);
    setInitialized(true); setBootstrapError('');
  }, [beginSourceSync]);

  const syncPresetBatch = useCallback(async (candidates, { fresh = false } = {}) => {
    const seeds = candidates.map(candidate => ({ ...buildSeedSource(candidate), ...(candidate.id ? { id: candidate.id } : {}) }));
    const generations = seeds.map(seed => beginSourceSync(seed.id));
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
        const { url: href, id: targetId } = seeds[index];
        const generation = generations[index];
        if (!isCurrentSourceSync(targetId, generation)) continue;
        try {
          const result = await api('/api/playlist', { name: candidate.name, url: href, fresh });
          if (!isCurrentSourceSync(targetId, generation)) continue;
          added++;
          totalChannels += result.channels.length;
          setSources(previous => previous.map(item => (item.id === targetId ? { ...carryForwardCommunityEventDates(result, item), id: item.id, enabled: item.enabled ?? true, syncing: false, lastError: '' } : item)));
          setLoading(false);
          setBootstrapError('');
        } catch (error) {
          if (!isCurrentSourceSync(targetId, generation)) continue;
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
      localStorage.removeItem('tivora.preset-pack.v19');
      localStorage.removeItem('tivora.preset-pack.v20');
      localStorage.removeItem('tivora.preset-pack.v21');
    } catch {}
    return { added, total: candidates.length, totalChannels, lastError };
  }, [beginSourceSync, isCurrentSourceSync]);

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
    if (!booted.current && (bootState.needsPresetSync || Array.isArray(bootState.needsCommunitySync) && bootState.needsCommunitySync.length > 0)) {
      booted.current = true;
      const toSync = !bootState.needsPresetSync ? [] : bootState.forceFreshPresets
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
      if (Array.isArray(bootState.needsCommunitySync) && bootState.needsCommunitySync.length > 0) toSync.unshift(...bootState.needsCommunitySync);
      if (toSync.length) {
        syncPresetBatch(toSync, { fresh: Boolean(bootState.forceFreshPresets || bootState.needsCommunitySync) }).finally(() => {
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
    // Isi yang baru dibaca dari localStorage tidak perlu ditulis ulang: itulah
    // jalur paling umum (kunjungan berulang) dan paling mahal (1,6 MB JSON).
    if (sources === persistedSourcesRef.current) return;
    // Sinkronisasi 9 preset menghasilkan hingga 9 pembaruan `sources` berturut-turut.
    // Menulis 1,6 MB JSON ke localStorage pada setiap pembaruan membuat ponsel
    // tersendat, jadi simpan sekali setelah keadaan tenang.
    const handle = setTimeout(() => {
      scheduleIdle(() => {
        try {
          const persisted = sources.map(compactSourceForStorage);
          localStorage.setItem('tivora.playlists.v1', JSON.stringify(persisted));
          persistedSourcesRef.current = sources;
          // Record the one-time offer only after the source itself is durable.
          // Removing or disabling it later must remain the viewer's choice.
          if (sources.some(source => source.type === 'url' && isCommunityEventSource(source.url))) {
            localStorage.setItem(COMMUNITY_EVENT_MIGRATION_KEY, JSON.stringify('applied'));
          }
          setStorageError(false);
        } catch { setStorageError(true); }
      });
    }, 900);
    return () => clearTimeout(handle);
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
        const incomingCandidate = {
          ...channel, name: cleanName, category,
          sourceUrl: source.url || '', sourceUpdatedAt: source.updatedAt,
        };
        // Old, already-hidden fixture labels often reuse a live event URL. Drop
        // those before conflict detection, but keep genuine ambiguous entries
        // quarantined above and continue checking all remaining identities.
        if (isUnverifiableEventListing(incomingCandidate)) continue;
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
          if (isCommunityEventSource(incomingCandidate.sourceUrl) && !isCommunityEventSource(existing.sourceUrl)) {
            // Preserve the community feed's curated fields and attribution even
            // if a matching, dated listing in another source was encountered first.
            const { eventStart, eventEnd, ...prior } = existing;
            map.set(channel.id, {
              ...prior, ...incomingCandidate, id: existing.id, sourceName: source.name,
              sourceIds: existing.sourceIds, sourceNames: existing.sourceNames, repoTags: existing.repoTags,
              providerTag: '', number: existing.number,
            });
          } else if (!isCommunityEventSource(existing.sourceUrl)) {
            if (!existing.providerTag && channelRepoTag) existing.providerTag = channelRepoTag;
            if (!existing.drm && channel.drm) existing.drm = channel.drm;
            if (!existing.streamKind && channel.streamKind) existing.streamKind = channel.streamKind;
          }
          continue;
        }

        const logoUrl = staticRuntime && channel.logoUrl?.startsWith('/api/image') ? (channel.logo || '') : channel.logoUrl;
        variantsById.set(channel.id, [incomingCandidate]);
        map.set(channel.id, {
          ...incomingCandidate,
          logoUrl,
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
    const list = [...map.values()]
      .filter(channel => !conflictingIds.has(channel.id))
      .map(channel => isCommunityEventSource(channel.sourceUrl)
        ? { ...channel, id: communityEventChannelId(channel) }
        : channel);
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
    const generation = beginSourceSync(id);
    try {
      const next = await api('/api/playlist', { url: source.url, name: source.name, fresh: true });
      if (!isCurrentSourceSync(id, generation)) throw new Error('Pembaruan sumber telah digantikan atau dibatalkan.');
      setSources(previous => previous.map(item => item.id === id
        ? { ...carryForwardCommunityEventDates(next, item), id: item.id, enabled: item.enabled, syncing: false, lastError: '' }
        : item));
      setLastLiveSyncAt(Date.now());
      return next;
    } catch (error) {
      if (isCurrentSourceSync(id, generation)) setSources(previous => previous.map(item => item.id === id ? { ...item, syncing: false, lastError: error.message } : item));
      throw error;
    }
  }, [sources, beginSourceSync, isCurrentSourceSync]);

  const syncLiveSources = useCallback(async ({ allEnabled = false } = {}) => {
    if (liveSyncBusyRef.current) return 0;
    const currentSources = sourcesRef.current.filter(item => item.enabled && item.type === 'url' && item.url);
    const targets = allEnabled
      ? currentSources
      : currentSources.filter(item => {
          // Retry the automatic feed even when its first fetch failed or all
          // entries were filtered out; its name need not contain "event".
          if (isCommunityEventSource(item.url)) return true;
          const slug = findMirroredPlaylistSlug(item.url);
          if (slug) return slug === 'bonetv' || slug === 'geulistv' || slug === 'goblogtv' || slug === 'olahraga' || slug === 'utama';
          return /live|event|sport|olahraga|bola|match|bone|geulis|goblog/i.test(`${item.name} ${item.url}`)
            || item.channels?.some(ch => ch.category === 'Live Event' || ch.category === 'Sepak Bola');
        });
    if (!targets.length) return 0;
    const eventFeeds = targets.filter(item => isCommunityEventSource(item.url));
    const others = targets.filter(item => !isCommunityEventSource(item.url));
    let selected;
    if (allEnabled) selected = targets;
    else {
      selected = eventFeeds.slice(0, 6);
      const slots = Math.min(6 - selected.length, others.length);
      const start = others.length ? liveSyncCursorRef.current % others.length : 0;
      for (let i = 0; i < slots; i++) selected.push(others[(start + i) % others.length]);
      if (others.length) liveSyncCursorRef.current = (start + slots) % others.length;
    }
    liveSyncBusyRef.current = true;
    setLiveSyncing(true);
    let updatedCount = 0;
    try {
      for (const target of selected) {
        // A viewer may disable or remove a later target while another fetch is
        // in flight; do not start new requests for that source afterwards.
        const current = sourcesRef.current.find(item => item.id === target.id);
        if (!current?.enabled || current.type !== 'url' || current.url !== target.url) continue;
        const generation = beginSourceSync(target.id);
        try {
          const next = await api('/api/playlist', { url: target.url, name: target.name, fresh: true });
          if (!isCurrentSourceSync(target.id, generation)) continue;
          updatedCount++;
          setSources(previous => previous.map(item => (
            item.id === target.id
              ? { ...carryForwardCommunityEventDates(next, item), id: item.id, enabled: item.enabled, syncing: false, lastError: '' }
              : item
          )));
        } catch (error) {
          if (!isCurrentSourceSync(target.id, generation)) continue;
          // Keep the cached copy, but disclose the failure. Dated community
          // listings disappear once their separately bounded fetch age expires.
          setSources(previous => previous.map(item => item.id === target.id
            ? { ...item, syncing: false, lastError: error.message || 'Sumber tidak merespons.' }
            : item));
        }
      }
      if (updatedCount > 0) setLastLiveSyncAt(Date.now());
      return updatedCount;
    } finally {
      liveSyncBusyRef.current = false;
      setLiveSyncing(false);
    }
  }, [beginSourceSync, isCurrentSourceSync]);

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
  const removeSource = useCallback(id => {
    beginSourceSync(id);
    setSources(previous => previous.filter(item => item.id !== id));
  }, [beginSourceSync]);
  const toggleSource = useCallback(id => {
    beginSourceSync(id);
    setSources(previous => previous.map(item => item.id === id ? { ...item, enabled: !item.enabled, syncing: false } : item));
  }, [beginSourceSync]);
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
const RECOMMENDED_STATIONS = ['TVRI', 'Indosiar', 'RCTI', 'SCTV', 'GTV', 'Metro TV', 'MDTV', 'Moji', 'MNCTV', 'Trans TV', 'Trans7', 'ANTV', 'Kompas TV', 'TVOne', 'CNN Indonesia', 'CNBC Indonesia', 'iNews', 'RTV', 'BTV', 'Nusantara TV', 'DAAI TV', 'BRTV', 'UGTV', 'Berita Satu', 'Nat Geo', 'HBO', 'ESPN', 'CNN International', 'Discovery Channel', 'Cartoon Network'];
const RECOMMENDED_RANK = new Map(RECOMMENDED_STATIONS.map((name, index) => [canonicalChannelBaseKey(name), index]));

// Nama channel berulang ribuan kali; kunci normalisasinya mahal (regex), jadi
// hasilnya di-cache. Ini memangkas biaya pengurutan katalog 5.000+ channel.
const canonicalKeyCache = new Map();
function cachedCanonicalKey(name) {
  if (typeof name !== 'string') return '';
  const hit = canonicalKeyCache.get(name);
  if (hit !== undefined) return hit;
  if (canonicalKeyCache.size > 8000) canonicalKeyCache.clear();
  const key = canonicalChannelBaseKey(name);
  canonicalKeyCache.set(name, key);
  return key;
}

export function sortRecommended(channels, statusMap = {}) {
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
    const name = cachedCanonicalKey(channel.name);
    const index = RECOMMENDED_RANK.get(name) ?? -1;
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
