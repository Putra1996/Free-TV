import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EXAMPLE_SOURCES, parseM3U, stableId } from '../../lib/playlist.mjs';
import { DEFAULT_STREAM_SETTINGS, normalizeSettings, normalizeChannelQualities, normalizeQuality } from '../../lib/streaming.mjs';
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
    const { url, name } = data;
    if (typeof url !== 'string' || !url.trim()) throw new Error('Masukkan URL playlist.');
    let parsedUrl;
    try { parsedUrl = new URL(url.trim()); } catch { throw new Error('Format URL playlist tidak valid.'); }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      throw new Error('Gunakan URL playlist HTTP atau HTTPS tanpa kredensial.');
    }
    if (typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'https:' && parsedUrl.protocol === 'http:') {
      throw new Error('URL playlist menggunakan HTTP tidak terenkripsi yang diblokir pada halaman HTTPS. Gunakan URL HTTPS atau unggah file .m3u secara langsung.');
    }
    const title = typeof name === 'string' ? name.trim().slice(0, 100) : '';
    let response;
    try {
      response = await fetchImpl(parsedUrl.href, { method: 'GET', signal });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new Error('Sumber playlist membatasi akses langsung dari browser (CORS) atau sedang tidak aktif. Unduh file .m3u lalu gunakan tab Unggah file / Tempel M3U.');
    }
    if (!response.ok) throw new Error(`Sumber playlist mengembalikan status ${response.status}.`);
    const content = await response.text();
    if (content.length > 12 * 1024 * 1024) throw new Error('Ukuran playlist melebihi batas 12 MB.');
    const parsed = parseM3U(content, { baseUrl: response.url || parsedUrl.href, title: title || 'Siaran langsung' });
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

export function useLibrary() {
  // A lazy initializer avoids reparsing a large playlist on every React render.
  const [initial] = useState(() => {
    const value = readStorage('tivora.playlists.v1', null);
    if (value === null) return null;
    return Array.isArray(value) ? value.filter(source => source && typeof source.id === 'string' && typeof source.name === 'string' && Array.isArray(source.channels)).map(source => ({ ...source, channels: source.channels.filter(channel => channel && typeof channel.id === 'string' && typeof channel.name === 'string' && typeof channel.url === 'string') })) : [];
  });
  const [sources, setSources] = useState(() => initial || []);
  const [initialized, setInitialized] = useState(initial !== null);
  const [loading, setLoading] = useState(initial === null);
  const [bootstrapError, setBootstrapError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [favorites, setFavorites, favoriteStorageError] = useStoredState('tivora.favorites.v1', [], asIds);
  const [history, setHistory, historyStorageError] = useStoredState('tivora.history.v1', [], asHistory);
  const [settings, setRawSettings, settingsStorageError] = useStoredState('tivora.settings.v1', DEFAULT_SETTINGS, normalizeSettings);
  const [channelQualities, setChannelQualities, qualityStorageError] = useStoredState('tivora.channel-qualities.v2', {}, normalizeChannelQualities);
  const [view, setView] = useStoredState('tivora.view.v1', 'grid', value => value === 'list' ? 'list' : 'grid');
  const booted = useRef(false);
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
    setSources(previous => previous.some(item => item.id === source.id) ? previous.map(item => item.id === source.id ? source : item) : [...previous, source]);
    setInitialized(true); setBootstrapError('');
  }, []);
  const loadDefault = useCallback(async () => {
    setLoading(true); setBootstrapError('');
    let lastError = null;
    try {
      for (const candidate of EXAMPLE_SOURCES) {
        try {
          addSource(await api('/api/playlist', candidate));
          lastError = null;
          break;
        } catch (error) { lastError = error; }
      }
      if (lastError) setBootstrapError(lastError.message);
    } finally { setLoading(false); setInitialized(true); }
  }, [addSource]);
  useEffect(() => { if (!booted.current && initial === null) { booted.current = true; loadDefault(); } }, [initial, loadDefault]);
  useEffect(() => {
    if (!initialized) return;
    try { localStorage.setItem('tivora.playlists.v1', JSON.stringify(sources)); setStorageError(false); }
    catch { setStorageError(true); }
  }, [sources, initialized]);

  const channels = useMemo(() => {
    const map = new Map();
    const staticRuntime = isStaticHost();
    for (const source of sources.filter(item => item.enabled)) for (const channel of source.channels) {
      if (map.has(channel.id)) { map.get(channel.id).sourceIds.push(source.id); continue; }
      const logoUrl = staticRuntime && channel.logoUrl?.startsWith('/api/image') ? (channel.logo || '') : channel.logoUrl;
      map.set(channel.id, { ...channel, logoUrl, sourceIds: [source.id], sourceName: source.name, number: map.size + 1 });
    }
    return [...map.values()];
  }, [sources]);
  const refreshSource = useCallback(async id => {
    const source = sources.find(item => item.id === id);
    if (!source || source.type !== 'url') throw new Error('Unggah ulang file untuk memperbarui playlist lokal.');
    try { const next = await api('/api/playlist', { url: source.url, name: source.name, fresh: true }); addSource({ ...next, enabled: source.enabled }); return next; }
    catch (error) { setSources(previous => previous.map(item => item.id === id ? { ...item, lastError: error.message } : item)); throw error; }
  }, [sources, addSource]);
  const toggleFavorite = useCallback(id => setFavorites(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]), [setFavorites]);
  const markWatched = useCallback(id => setHistory(previous => [{ id, at: Date.now() }, ...previous.filter(item => item.id !== id)].slice(0, 100)), [setHistory]);
  const removeSource = useCallback(id => setSources(previous => previous.filter(item => item.id !== id)), []);
  const toggleSource = useCallback(id => setSources(previous => previous.map(item => item.id === id ? { ...item, enabled: !item.enabled } : item)), []);
  return {
    sources, channels, loading, bootstrapError, loadDefault, addSource, refreshSource, removeSource, toggleSource,
    favorites, toggleFavorite, setFavorites, history, markWatched, setHistory, settings, setSettings,
    channelQualities, setChannelQuality, applyGlobalQuality,
    view, setView, storageError: storageError || favoriteStorageError || historyStorageError || qualityStorageError || settingsStorageError,
  };
}

export const categoryOrder = ['Hiburan', 'Film', 'Olahraga', 'Berita', 'Dokumenter', 'Anak-anak', 'Musik', 'Religi', 'Edukasi', 'Dewasa'];
export function sortRecommended(channels) {
  const recommendations = ['Nat Geo HD', 'HBO HD', 'ESPN HD', 'CNN International', 'Discovery Channel  HD', 'Cartoon Network HD', 'AMC HD', 'Disney HD', 'Animal Planet HD', 'TNT HD', 'Sony HD', 'History Channel HD'];
  const normalize = name => name.toLowerCase().replace(/\s+/g, ' ').trim();
  const preferHttps = isStaticHost() && typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'https:';
  const seen = new Set();
  return channels.map(channel => {
    const name = normalize(channel.name);
    const index = recommendations.findIndex(item => normalize(item) === name);
    const baseRank = index < 0 || seen.has(name) ? 100 : index;
    const rank = preferHttps && /^http:/i.test(channel.url) ? baseRank + 200 : baseRank;
    seen.add(name);
    return { channel, rank };
  }).sort((a, b) => a.rank - b.rank).map(item => item.channel);
}
export function timeAgo(timestamp) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return 'Baru saja';
  if (minutes < 60) return `${minutes} menit lalu`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} jam lalu`;
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short' }).format(timestamp);
}
