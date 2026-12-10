import { lazy, memo, startTransition, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDownUp, ArrowRight, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Clapperboard, ClipboardPaste, Clock3, EyeOff, FileUp, Flame, FolderGit2, Globe2, Heart, History, House, Layers, LayoutGrid, Link2, List, ListVideo, LoaderCircle, Menu, Monitor, MonitorPlay, Moon, Mountain, Music2, Newspaper, Play, Plus, Radar, Radio, RefreshCw, Search, Settings2, ShieldCheck, Shuffle, Smile, Sparkles, Square, Sun, Trash2, Trophy, Tv, Upload, Volleyball, X } from 'lucide-react';
import ChannelCard, { ChannelSkeleton, navigateChannelGrid } from './components/ChannelCard.jsx';
import { BrandMark, Toggle } from './components/ui-bits.jsx';
import ImportDialog from './components/ImportDialog.jsx';
import Modal from './components/Modal.jsx';
import { useChannelHealth } from './lib/channel-health.js';
import { categoryOrder, sortRecommended, timeAgo, useLibrary } from './lib/library.js';
import { LIVE_COMPETITIONS, competitionById, competitionIdsForChannel, liveEventSortRank } from '../lib/live-events.mjs';
import { PlaybackClient } from './lib/playback-client.js';
import { installTvNavigation, isRemoteBack } from './lib/tv-navigation.js';
import { applyPerfMode, detectDeviceClass, readPerfPreference, resolvePerfMode, writePerfPreference } from './lib/device-profile.js';
import { guideCoverage, useProgrammeGuide } from './lib/use-programme-guide.js';
import { normalizeProgrammeSearch, programmeMatchesQuery, programmesForChannel, programmeStatus } from '../lib/programme-guide.mjs';
import { EXAMPLE_SOURCES, canFailoverBetweenChannels, extractLiveEventMeta, findMirroredPlaylistSlug, inferSportDiscipline, isCommunityEventSource, isLiveEventChannel, isUnverifiableEventListing, redactSource } from '../lib/playlist.mjs';

// Batch kartu lebih kecil agar DOM & RAM tetap ringan saat halaman dibuka.
const PAGE_SIZE = 24;
const HOME_CARD_LIMIT = 18;
const sharedPrefetchClient = new PlaybackClient();
let playerPreloaded = false;
// Grid channel dipisah dan di-memo: mengetik, membuka pemutar, atau mengganti
// channel tidak lagi merender ulang puluhan kartu yang isinya sama.
const ChannelGrid = memo(function ChannelGrid({ channels, home, listView, loading, favoriteSet, statuses, showQuality, historyMode, onFavorite, onPlay, onWarm, onRecheck, programmesFor, now }) {
  const gridClass = `channel-grid ${!home && listView ? 'list-view' : ''} ${home ? 'home-channel-grid' : ''}`;
  return <div className={gridClass} onKeyDown={navigateChannelGrid}>
    {loading
      ? Array.from({ length: 6 }, (_item, index) => <ChannelSkeleton key={index} />)
      : channels.map(channel => (
        <ChannelCard
          key={channel.id}
          channel={channel}
          favorite={favoriteSet.has(channel.id)}
          healthStatus={statuses?.[channel.id]}
          onFavorite={onFavorite}
          onPlay={onPlay}
          onWarm={onWarm}
          onRecheck={onRecheck}
          showQuality={showQuality}
          watchedAt={historyMode && channel.watchedAt ? timeAgo(channel.watchedAt) : null}
          programmes={programmesFor(channel)}
          now={now}
        />
      ))}
  </div>;
});

// Kotak cari memegang nilainya sendiri: setiap ketikan hanya merender input ini,
// sementara katalog (ribuan channel) diperbarui sebagai pembaruan non-urgent.
const SearchField = memo(function SearchField({ initialQuery, onQuery, inputRef }) {
  const [value, setValue] = useState(initialQuery);
  useEffect(() => { setValue(current => (current === initialQuery ? current : initialQuery)); }, [initialQuery]);
  const update = next => { setValue(next); onQuery(next); };
  return (
    <div className={`global-search ${value ? 'has-query' : ''}`}>
      <Search size={17} />
      <input
        ref={inputRef}
        aria-label="Cari channel"
        placeholder="Cari channel, judul acara, liga, film, atau tim…"
        value={value}
        onChange={event => update(event.target.value)}
      />
      {value
        ? <button type="button" className="tiny-button" aria-label="Hapus pencarian" onClick={() => { update(''); inputRef.current?.focus(); }}><X size={15} /></button>
        : <kbd>/</kbd>}
    </div>
  );
});

const preloadPlayer = () => { if (!playerPreloaded) { playerPreloaded = true; import('./components/Player.jsx').catch(() => {}); } };
const Player = lazy(() => import('./components/Player.jsx'));
// Panduan acara hanya dipakai di halaman Live Event; dimuat saat dibutuhkan
// supaya bundel awal tetap ringan di ponsel.
const ProgrammeGuide = lazy(() => import('./components/ProgrammeGuide.jsx'));
const HelpDialog = lazy(() => import('./components/HelpDialog.jsx'));
const SettingsPanel = lazy(() => import('./components/SettingsPanel.jsx'));

const pageNames = {
  home: 'Beranda',
  live: 'Live Event',
  channels: 'Semua Channel',
  favorites: 'Favorit',
  history: 'Riwayat',
  playlists: 'Repositori & Playlist',
  settings: 'Pengaturan',
};

const categoryIcons = {
  Semua: LayoutGrid,
  'TV Indonesia': Tv,
  'Live Event': Radio,
  'Sepak Bola': Trophy,
  'Olahraga Voli': Volleyball,
  Badminton: Flame,
  Olahraga: Trophy,
  Berita: Newspaper,
  Film: Clapperboard,
  Hiburan: MonitorPlay,
  Dokumenter: Mountain,
  'Anak-anak': Smile,
  Musik: Music2,
  Religi: Globe2,
  Edukasi: Sparkles,
  'TV Internasional': Globe2,
  Dewasa: MonitorPlay,
};

const REPO_META_BY_SLUG = new Map(EXAMPLE_SOURCES.map(item => [item.slug, item]));

function sourceShortLabel(source) {
  if (!source) return 'Playlist';
  const slug = source.url ? findMirroredPlaylistSlug(source.url) : null;
  const preset = slug ? REPO_META_BY_SLUG.get(slug) : null;
  if (preset?.repoTag) return preset.repoTag;
  return String(source.name || 'Playlist').replace(/^Koleksi\s+/i, '').split('·')[0].trim().slice(0, 22);
}

function isFeaturedCommunityRepo(source) {
  const slug = source?.url ? findMirroredPlaylistSlug(source.url) : null;
  return slug === 'geulistv' || slug === 'bonetv' || slug === 'goblogtv';
}

export default function App() {
  const library = useLibrary();
  useEffect(() => installTvNavigation(), []);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 800px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 800px)');
    const update = event => setIsMobile(event.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  // Sinyal jaringan/perangkat: ponsel dengan koneksi hemat data tidak perlu
  // memeriksa puluhan sumber sekaligus saat aplikasi baru dibuka.
  const networkHint = useMemo(() => {
    const connection = globalThis.navigator?.connection || globalThis.navigator?.mozConnection || null;
    const effectiveType = String(connection?.effectiveType || '');
    const saveData = Boolean(connection?.saveData);
    return {
      saveData,
      slow: saveData || /(^|-)2g$/i.test(effectiveType) || effectiveType === 'slow-2g',
    };
  }, []);

  const [page, setPage] = useState('home');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('Semua');
  const [liveDiscipline, setLiveDiscipline] = useState('Semua');
  const [scheduleFilter, setScheduleFilter] = useState('all');
  const [searchScope, setSearchScope] = useState('all');
  const [liveRepoFilter, setLiveRepoFilter] = useState('all');
  const [liveCompetition, setLiveCompetition] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sort, setSort] = useState('recommended');
  const [perfPreference, setPerfPreference] = useState(readPerfPreference);
  const deviceClass = useMemo(() => detectDeviceClass(), []);
  const perfMode = resolvePerfMode(perfPreference, deviceClass);
  const liteMode = perfMode === 'lite';
  // Perangkat lambat (TV) memakai batch kartu lebih kecil agar gulir tetap
  // mulus dan memori DOM tetap rendah.
  const cardBatch = liteMode ? 18 : PAGE_SIZE;
  const capCards = useCallback(limit => (liteMode ? Math.min(limit, 18) : limit), [liteMode]);
  const [visibleCount, setVisibleCount] = useState(cardBatch);
  const [showAllSidebarCategories, setShowAllSidebarCategories] = useState(false);
  const [importState, setImportState] = useState(null);
  const [activeChannel, setActiveChannel] = useState(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [now, setNow] = useState(Date.now());

  const searchRef = useRef(null);
  const addMenuRef = useRef(null);
  const loadMoreRef = useRef(null);
  const toastTimers = useRef([]);
  const programmeGuide = useProgrammeGuide();
  const guideStatus = guideCoverage(programmeGuide, now);
  const validGuide = guideStatus === 'ready' ? programmeGuide.guide : null;

  // Jam kasar (per 3 menit): label "sedang tayang" tidak perlu presisi detik,
  // sedangkan membangun ulang katalog 5.000 channel setiap 10–30 detik membuat
  // ponsel tersendat saat menggulir.
  const coarseClock = Math.floor(now / 180000);
  const coarseNow = coarseClock * 180000;
  const catalogChannels = useMemo(() => library.channels.filter(channel => !isUnverifiableEventListing(channel, coarseNow)), [library.channels, coarseNow]);
  const favoriteSet = useMemo(() => new Set(library.favorites), [library.favorites]);
  const channelById = useMemo(() => new Map(catalogChannels.map(channel => [channel.id, channel])), [catalogChannels]);
  const staleActiveCommunity = Boolean(activeChannel && isCommunityEventSource(activeChannel.sourceUrl) && !channelById.has(activeChannel.id));
  // Keep an ongoing stream playing if its listing disappears, but no longer
  // present the old match name as the identity of a reused event URL.
  const playerChannel = staleActiveCommunity ? { ...activeChannel, name: 'Acara komunitas · jadwal tidak tersedia' } : activeChannel;
  const favoriteChannels = useMemo(() => catalogChannels.filter(channel => favoriteSet.has(channel.id)), [catalogChannels, favoriteSet]);
  const historyChannels = useMemo(() => library.history.map(item => { const channel = channelById.get(item.id); return channel ? { ...channel, watchedAt: item.at } : null; }).filter(Boolean), [channelById, library.history]);
  // Indeks jadwal dibangun bertahap di waktu idle. Sebelumnya satu tugas
  // sinkron untuk 5.000+ channel (±200-400 ms di ponsel) yang bisa menunda
  // ketukan keyboard dan klik — penyebab INP tinggi saat interaksi.
  const [guideProgrammeMap, setGuideProgrammeMap] = useState(() => new Map());
  const guideBuildToken = useRef(0);
  useEffect(() => {
    const token = ++guideBuildToken.current;
    if (!validGuide) { setGuideProgrammeMap(new Map()); return undefined; }
    const result = new Map();
    let index = 0;
    const schedule = fn => (typeof globalThis.requestIdleCallback === 'function'
      ? globalThis.requestIdleCallback(fn, { timeout: 1200 })
      : setTimeout(fn, 0));
    const nowMs = () => globalThis.performance?.now?.() ?? Date.now();
    const step = () => {
      if (token !== guideBuildToken.current) return;
      // Anggaran ~6 ms per potongan: cukup untuk ponsel kelas bawah dan iOS,
      // yang menyisakan waktu untuk ketukan keyboard/klik (INP).
      const started = nowMs();
      do {
        const channel = catalogChannels[index];
        const programmes = programmesForChannel(channel, validGuide, coarseNow);
        if (programmes.length) result.set(channel.id, programmes);
        index += 1;
      } while (index < catalogChannels.length && nowMs() - started < 6);
      if (index < catalogChannels.length) schedule(step);
      else setGuideProgrammeMap(result);
    };
    step();
    return () => { guideBuildToken.current += 1; };
  }, [catalogChannels, validGuide, coarseNow]);
  // Include every genre with a matching guide, plus sports/event channels even
  // when their schedule is unavailable. A playlist label is not itself a fixture.
  const liveHubChannels = useMemo(() => catalogChannels.filter(channel => guideProgrammeMap.has(channel.id) || isLiveEventChannel(channel) || ['Sepak Bola', 'Badminton', 'Olahraga Voli', 'Olahraga'].includes(channel.category)), [catalogChannels, guideProgrammeMap]);
  const strictLiveEventCount = useMemo(() => catalogChannels.filter(channel => isLiveEventChannel(channel)).length, [catalogChannels]);
  const activeSources = useMemo(() => library.sources.filter(source => source.enabled), [library.sources]);
  const communityEventSource = activeSources.find(source => source.type === 'url' && isCommunityEventSource(source.url));
  const hideOffline = Boolean(library.settings.hideOffline);
  const hasModal = Boolean(importState || activeChannel || helpOpen || confirmation);

  const notify = useCallback((message, type = 'success') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts(previous => [...previous.slice(-2), { id, message, type }]);
    const timer = setTimeout(() => setToasts(previous => previous.filter(item => item.id !== id)), type === 'error' ? 6500 : 4200);
    toastTimers.current.push(timer);
  }, []);

  useEffect(() => {
    const tickMs = page === 'live' ? (isMobile ? 20000 : 10000) : (isMobile ? 60000 : 30000);
    const updateClock = () => setNow(Date.now());
    const onVisible = () => { if (document.visibilityState === 'visible') updateClock(); };
    updateClock();
    const interval = setInterval(updateClock, tickMs);
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible); };
  }, [page, isMobile]);

  useEffect(() => () => { toastTimers.current.forEach(clearTimeout); }, []);

  useEffect(() => {
    if (page !== 'live' || library.loading || !communityEventSource) return;
    if (Date.now() - Number(communityEventSource.updatedAt || 0) > 45_000) {
      library.syncLiveSources().catch(() => {});
    }
  }, [page, library.loading, library.syncLiveSources, communityEventSource?.id, communityEventSource?.updatedAt]);

  const navigate = useCallback(next => {
    setPage(next);
    setQuery('');
    setCategory('Semua');
    setLiveDiscipline('Semua');
    setScheduleFilter('all');
    setSearchScope('all');
    setLiveRepoFilter('all');
    setSourceFilter('all');
    setStatusFilter('all');
    setVisibleCount(cardBatch);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const listener = event => {
      if (hasModal || event.defaultPrevented) return;
      const typing = event.target instanceof Element && event.target.matches('input, textarea, select');
      const key = event.key || '';
      if ((key === '/' && !typing) || ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'k')) {
        event.preventDefault(); searchRef.current?.focus();
      }
      if (key.toLowerCase() === 'n' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault(); setAddMenuOpen(false); setImportState({});
      }
      if (isRemoteBack(event)) {
        event.preventDefault();
        if (page !== 'home' && !query && !sidebarOpen && !addMenuOpen) navigate('home');
        else { setQuery(''); setSidebarOpen(false); setAddMenuOpen(false); searchRef.current?.blur(); }
      }
    };
    const closeDropdown = event => {
      if (addMenuRef.current && !addMenuRef.current.contains(event.target)) setAddMenuOpen(false);
    };
    document.addEventListener('keydown', listener);
    document.addEventListener('mousedown', closeDropdown);
    return () => { document.removeEventListener('keydown', listener); document.removeEventListener('mousedown', closeDropdown); };
  }, [hasModal, page, query, sidebarOpen, addMenuOpen, navigate]);

  useEffect(() => { setVisibleCount(cardBatch); }, [cardBatch, category, liveDiscipline, liveCompetition, liveRepoFilter, scheduleFilter, searchScope, query, sourceFilter, statusFilter, hideOffline, page]);

  // Terapkan mode tampilan (ringan/penuh) dan simpan pilihan pengguna.
  useEffect(() => {
    applyPerfMode(perfMode);
    writePerfPreference(perfPreference);
  }, [perfMode, perfPreference]);

  const liveRepoTabs = useMemo(() => {
    const buckets = {
      'Bone TV': { total: 0, match: 0 },
      'Geulis TV': { total: 0, match: 0 },
      'Goblog TV': { total: 0, match: 0 },
      other: { total: 0, match: 0 },
    };
    for (const ch of liveHubChannels) {
      const meta = extractLiveEventMeta(ch);
      const isMatch = isLiveEventChannel(ch);
      if (!meta.repoSources.length) {
        buckets.other.total++;
        if (isMatch) buckets.other.match++;
      } else {
        for (const repoName of meta.repoSources) {
          if (buckets[repoName]) {
            buckets[repoName].total++;
            if (isMatch) buckets[repoName].match++;
          }
        }
      }
    }
    const tabs = [
      { id: 'all', label: 'Semua Sumber', total: liveHubChannels.length, match: strictLiveEventCount },
      { id: 'Bone TV', label: 'Bone TV', total: buckets['Bone TV'].total, match: buckets['Bone TV'].match },
      { id: 'Geulis TV', label: 'Geulis TV', total: buckets['Geulis TV'].total, match: buckets['Geulis TV'].match },
      { id: 'Goblog TV', label: 'Goblog TV', total: buckets['Goblog TV'].total, match: buckets['Goblog TV'].match },
    ];
    if (buckets.other.total > 0) {
      tabs.push({ id: 'other', label: 'Sumber Lain', total: buckets.other.total, match: buckets.other.match });
    }
    return tabs;
  }, [liveHubChannels, strictLiveEventCount]);

  // Peta id kanal → kompetisi dihitung sekali per katalog, bukan tiap filter.
  const competitionIndex = useMemo(() => {
    const map = new Map();
    for (const channel of catalogChannels) map.set(channel.id, competitionIdsForChannel(channel));
    return map;
  }, [catalogChannels]);

  const baseChannels = useMemo(() => {
    const base = page === 'favorites'
      ? favoriteChannels
      : page === 'history'
        ? historyChannels
        : page === 'live'
          ? liveHubChannels
          : catalogChannels;
    const bySource = sourceFilter === 'all' ? base : base.filter(channel => channel.sourceIds.includes(sourceFilter));
    let result = bySource;
    if (page === 'live' && liveRepoFilter !== 'all') {
      result = result.filter(channel => {
        const meta = extractLiveEventMeta(channel);
        if (liveRepoFilter === 'other') return meta.repoSources.length === 0;
        return meta.repoSources.includes(liveRepoFilter);
      });
    }
    if (page === 'live' && liveCompetition !== 'all') {
      result = result.filter(channel => (competitionIndex.get(channel.id) || competitionIdsForChannel(channel)).includes(liveCompetition));
    }
    return result;
  }, [page, favoriteChannels, historyChannels, liveHubChannels, catalogChannels, sourceFilter, liveRepoFilter, liveCompetition, competitionIndex]);

  const allCatalogCategories = useMemo(() => {
    const counts = new Map();
    for (const channel of catalogChannels) counts.set(channel.category, (counts.get(channel.category) || 0) + 1);
    return [...counts.keys()]
      .sort((a, b) => {
        const first = categoryOrder.indexOf(a); const second = categoryOrder.indexOf(b);
        return (first < 0 ? 99 : first) - (second < 0 ? 99 : second);
      })
      .map(name => ({ name, count: counts.get(name) }));
  }, [catalogChannels]);

  const categories = useMemo(() => {
    const counts = new Map();
    for (const channel of baseChannels) counts.set(channel.category, (counts.get(channel.category) || 0) + 1);
    const list = [...counts.keys()].sort((a, b) => {
      const first = categoryOrder.indexOf(a); const second = categoryOrder.indexOf(b);
      return (first < 0 ? 99 : first) - (second < 0 ? 99 : second);
    });
    return [{ name: 'Semua', count: baseChannels.length }, ...list.map(name => ({ name, count: counts.get(name) }))];
  }, [baseChannels]);

  const liveDisciplineTabs = useMemo(() => {
    let matchCount = 0;
    let bolaCount = 0;
    let badmintonCount = 0;
    let voliCount = 0;
    let otherSportCount = 0;
    for (const ch of baseChannels) {
      if (isLiveEventChannel(ch)) matchCount++;
      if (!isLiveEventChannel(ch) && !['Sepak Bola', 'Badminton', 'Olahraga Voli', 'Olahraga'].includes(ch.category)) continue;
      const disc = inferSportDiscipline(ch);
      if (disc === 'Sepak Bola') bolaCount++;
      else if (disc === 'Badminton') badmintonCount++;
      else if (disc === 'Olahraga Voli') voliCount++;
      else otherSportCount++;
    }
    return [
      { id: 'Semua', label: 'Semua Acara & Sport', count: baseChannels.length, icon: Radio },
      { id: 'Match', label: 'Kanal Event', count: matchCount, icon: Flame },
      { id: 'Sepak Bola', label: 'Sepak Bola', count: bolaCount, icon: Trophy },
      { id: 'Badminton', label: 'Badminton', count: badmintonCount, icon: Flame },
      { id: 'Olahraga Voli', label: 'Bola Voli', count: voliCount, icon: Volleyball },
      { id: 'Olahraga', label: 'Olahraga Lain', count: otherSportCount, icon: Trophy },
    ].filter(tab => tab.id === 'Semua' || tab.id === 'Match' || tab.count > 0);
  }, [baseChannels]);

  // Kompetisi unggulan selalu tampil (walau hitungannya 0) supaya pengguna
  // tahu apa yang dipantau; sisanya muncul hanya bila ada salurannya.
  const liveCompetitionTabs = useMemo(() => {
    const counts = new Map();
    for (const channel of baseChannels) {
      for (const id of competitionIndex.get(channel.id) || competitionIdsForChannel(channel)) {
        counts.set(id, (counts.get(id) || 0) + 1);
      }
    }
    const alwaysShow = new Set(['voli-korea', 'badminton', 'timnas', 'ucl', 'mls', 'saudi']);
    const items = LIVE_COMPETITIONS
      .filter(item => alwaysShow.has(item.id) || (counts.get(item.id) || 0) > 0)
      .map(item => ({ id: item.id, label: item.label, count: counts.get(item.id) || 0, hint: item.hint }));
    return [
      { id: 'all', label: 'Semua Kompetisi', count: baseChannels.length, hint: 'Semua siaran olahraga yang sedang dipantau' },
      ...items,
    ];
  }, [baseChannels, competitionIndex]);

  const activeCompetition = liveCompetition === 'all' ? null : competitionById(liveCompetition);

  // Keystrokes stay cheap: the search haystack (and its accent-free form) is
  // built once per catalog instead of being rebuilt for every channel on every
  // typed character. The query itself is deferred so the input paints first.
  const deferredQuery = useDeferredValue(query);
  const searching = Boolean(deferredQuery.trim());
  const searchIndex = useMemo(() => {
    if (!searching) return null;
    const index = new Map();
    for (const channel of baseChannels) {
      const safeGroup = isLiveEventChannel(channel) ? '' : (channel.group || '');
      const text = `${channel.name} ${channel.category} ${safeGroup} ${channel.sourceName || ''} ${(channel.repoTags || []).join(' ')}`.toLocaleLowerCase();
      index.set(channel.id, { text, normalized: normalizeProgrammeSearch(text) });
    }
    return index;
  }, [baseChannels, searching]);

  const categoryMatched = useMemo(() => {
    const q = deferredQuery.trim().toLocaleLowerCase();
    const normalizedQuery = normalizeProgrammeSearch(deferredQuery);
    return baseChannels.filter(channel => {
      if (page === 'live') {
        if (liveDiscipline === 'Match' && !isLiveEventChannel(channel)) return false;
        if (liveDiscipline !== 'Semua' && liveDiscipline !== 'Match') {
          const sportsChannel = isLiveEventChannel(channel) || ['Sepak Bola', 'Badminton', 'Olahraga Voli', 'Olahraga'].includes(channel.category);
          if (!sportsChannel || inferSportDiscipline(channel) !== liveDiscipline) return false;
        }
      } else if (category !== 'Semua' && channel.category !== category) {
        return false;
      }
      const programmes = guideProgrammeMap.get(channel.id) || [];
      const relevant = scheduleFilter === 'all' ? programmes : programmes.filter(item => programmeStatus(item, now) === scheduleFilter);
      if (scheduleFilter !== 'all' && relevant.length === 0) return false;
      if (!q) return searchScope !== 'programme' || relevant.length > 0;
      // Unverified event-group labels can be months old. Search actual station
      // metadata and dated programmes, not a group name suggesting a fixture.
      const entry = searchIndex?.get(channel.id);
      const channelMatch = Boolean(entry && (entry.text.includes(q) || (normalizedQuery && entry.normalized.includes(normalizedQuery))));
      const programmeMatch = searchScope === 'channel' ? false : relevant.some(item => programmeMatchesQuery(item, deferredQuery));
      return searchScope === 'programme' ? programmeMatch : searchScope === 'channel' ? channelMatch : channelMatch || programmeMatch;
    });
  }, [baseChannels, searchIndex, page, liveDiscipline, category, deferredQuery, guideProgrammeMap, scheduleFilter, searchScope, now]);

  const probeTargets = useMemo(() => {
    if (!['home', 'live', 'channels', 'favorites', 'history'].includes(page)) return [];
    const cap = page === 'home' ? (isMobile ? 12 : 22) : Math.min(visibleCount, isMobile ? 18 : 36);
    if (page === 'home') {
      const homeTop = categoryMatched.slice(0, isMobile ? 8 : 16);
      const liveSample = liveHubChannels.slice(0, isMobile ? 4 : 6);
      const seen = new Set(homeTop.map(ch => ch.id));
      for (const ch of liveSample) if (!seen.has(ch.id)) homeTop.push(ch);
      return homeTop;
    }
    return categoryMatched.slice(0, cap);
  }, [page, categoryMatched, liveHubChannels, visibleCount, isMobile]);

  // Saat pemutar terbuka, probe latar belakang dijeda supaya bandwidth dan
  // kuota relay sepenuhnya dipakai untuk streaming.
  const health = useChannelHealth(probeTargets, {
    realtimeFast: page === 'live',
    paused: Boolean(playerChannel),
    probeLimit: isMobile ? 14 : 28,
    bootDelay: isMobile ? 1200 : 850,
    networkDisabled: networkHint.slow,
  });

  const recommended = useMemo(() => sortRecommended(catalogChannels, health.statuses), [catalogChannels, health.statuses]);
  const featured = recommended.find(channel => health.statuses[channel.id] === 'online')
    || recommended.find(channel => (channel.category === 'TV Indonesia' || channel.category === 'Dokumenter') && health.statuses[channel.id] !== 'offline')
    || recommended[0];
  const lastWatchedChannel = useMemo(
    () => historyChannels.find(ch => health.statuses[ch.id] !== 'offline') || null,
    [historyChannels, health.statuses],
  );

  const statusCounts = useMemo(() => {
    let online = 0;
    let offline = 0;
    for (const ch of categoryMatched) {
      if (health.statuses[ch.id] === 'online') online++;
      else if (health.statuses[ch.id] === 'offline') offline++;
    }
    return { online, offline };
  }, [categoryMatched, health.statuses]);

  const filtered = useMemo(() => {
    let result = categoryMatched;
    if (statusFilter !== 'all') {
      result = result.filter(channel => health.statuses[channel.id] === statusFilter);
    } else if (hideOffline) {
      result = result.filter(channel => health.statuses[channel.id] !== 'offline');
    }
    if (sort === 'az') result = [...result].sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'za') result = [...result].sort((a, b) => b.name.localeCompare(a.name));
    else if (page === 'live') {
      result = [...result].sort((a, b) => {
        const aOnline = health.statuses[a.id] === 'online' ? -2 : health.statuses[a.id] === 'offline' ? 3 : 0;
        const bOnline = health.statuses[b.id] === 'online' ? -2 : health.statuses[b.id] === 'offline' ? 3 : 0;
        if (aOnline !== bOnline) return aOnline - bOnline;
        const aMatch = isLiveEventChannel(a) ? -1 : 0;
        const bMatch = isLiveEventChannel(b) ? -1 : 0;
        if (aMatch !== bMatch) return aMatch - bMatch;
        // Pertandingan yang sedang berjalan dulu, lalu kickoff terdekat.
        const aRank = liveEventSortRank(a, now);
        const bRank = liveEventSortRank(b, now);
        if (aRank.bucket !== bRank.bucket) return aRank.bucket - bRank.bucket;
        if (aRank.at !== bRank.at) return aRank.at - bRank.at;
        return 0;
      });
    } else if (page !== 'history') {
      result = sortRecommended(result, health.statuses);
    }
    return result;
  }, [categoryMatched, statusFilter, hideOffline, sort, page, health.statuses, now]);

  // Progressive infinite-scroll sentinel for low DOM memory footprint
  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    if (page === 'home' || filtered.length <= visibleCount) return undefined;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisibleCount(previous => Math.min(filtered.length, previous + cardBatch));
      }
    }, { rootMargin: '260px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [page, filtered.length, visibleCount, cardBatch]);

  const visibleCards = useMemo(() => {
    if (library.loading) return [];
    const limit = capCards(page === 'home' ? HOME_CARD_LIMIT : visibleCount);
    return filtered.slice(0, limit);
  }, [filtered, library.loading, capCards, page, visibleCount]);

  const toggleFavorite = useCallback(id => {
    const wasFavorite = favoriteSet.has(id);
    library.toggleFavorite(id);
    notify(wasFavorite ? 'Channel dihapus dari favorit.' : 'Channel ditambahkan ke favorit.');
  }, [favoriteSet, library.toggleFavorite, notify]);

  const toggleHideOffline = useCallback(() => {
    const next = !hideOffline;
    library.setSettings(prev => ({ ...prev, hideOffline: next }));
    if (next && statusFilter === 'offline') setStatusFilter('all');
    notify(next ? 'Channel berstatus Offline disembunyikan otomatis.' : 'Semua channel ditampilkan kembali.', 'info');
  }, [hideOffline, library, statusFilter, notify]);

  const handleRecheckChannel = useCallback(async channel => {
    if (!channel) return;
    const next = await health.recheckSingleChannel(channel);
    if (next === 'online') {
      notify(`${channel.name}: sumber merespons; pemutaran dan identitas gambar belum dipastikan.`);
    } else {
      notify(`${channel.name} masih Offline saat ini.`, 'info');
    }
  }, [health, notify]);

  const selectChannelDirect = useCallback(channel => {
    if (!channel) return;
    preloadPlayer();
    setActiveChannel(channel);
  }, []);

  const playChannel = useCallback(async channel => {
    if (!channel) return;
    const currentStatus = health.statuses[channel.id];
    if (currentStatus === 'offline') {
      const onlineAlternate = catalogChannels.find(item => health.statuses[item.id] === 'online' && canFailoverBetweenChannels(channel, item));
      if (onlineAlternate) {
        preloadPlayer();
        setActiveChannel(onlineAlternate);
        notify(`Membuka server aktif ${onlineAlternate.name}.`, 'info');
        return;
      }
      const unblockedAlternate = catalogChannels.find(item => health.statuses[item.id] !== 'offline' && canFailoverBetweenChannels(channel, item));
      const targetChannel = unblockedAlternate || channel;
      preloadPlayer();
      setActiveChannel(targetChannel);
      health.recheckSingleChannel(targetChannel).catch(() => {});
      return;
    }
    preloadPlayer();
    setActiveChannel(channel);
  }, [health, catalogChannels, notify]);

  const playRandomOnline = useCallback(() => {
    const onlinePool = categoryMatched.filter(ch => health.statuses[ch.id] === 'online');
    const fallbackPool = onlinePool.length ? onlinePool : categoryMatched.filter(ch => health.statuses[ch.id] !== 'offline');
    if (!fallbackPool.length) {
      notify('Belum ada saluran Online untuk diputar acak.', 'info');
      return;
    }
    const picked = fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
    playChannel(picked);
  }, [categoryMatched, health.statuses, playChannel, notify]);

  const handleBatchScan = useCallback(async () => {
    if (health.scanProgress.active) {
      health.stopBatchScan();
      notify('Pemindaian saluran dihentikan.', 'info');
      return;
    }
    const targets = categoryMatched.slice(0, 96);
    if (!targets.length) return;
    const res = await health.startBatchScan(targets);
    notify(`Pindai selesai: ${res.online} Online · ${res.offline} Offline.`);
  }, [health, categoryMatched, notify]);

  const warmChannelToken = useCallback(channel => {
    if (!channel?.url || health.statuses[channel.id] === 'offline') return;
    preloadPlayer();
    sharedPrefetchClient.prefetch(channel);
  }, [health.statuses]);

  // Ref halaman supaya handler pencarian tetap stabil (tidak dibuat ulang tiap render).
  const pageRef = useRef(page);
  useEffect(() => { pageRef.current = page; }, [page]);

  const handleQueryChange = useCallback(next => {
    startTransition(() => {
      setQuery(next);
      if (!['channels', 'live', 'favorites', 'history'].includes(pageRef.current)) {
        setPage('channels'); setCategory('Semua');
      }
    });
  }, []);

  const toggleQuickTheme = useCallback(() => {
    const next = library.resolvedTheme === 'dark' ? 'light' : 'dark';
    library.setTheme(next);
    notify(next === 'light' ? 'Tampilan Mode Terang diaktifkan.' : 'Tampilan Mode Gelap diaktifkan.', 'info');
  }, [library, notify]);

  const handleRealtimeRefreshNow = useCallback(async () => {
    const targets = categoryMatched.slice(0, Math.min(visibleCount, 28));
    health.recheckChannels(targets);
    const updated = await library.syncLiveSources();
    programmeGuide.refresh();
    notify(updated ? `${updated} playlist diperbarui; pemeriksaan sumber dan jadwal dimulai.` : 'Tidak ada playlist yang berhasil diperbarui. Pemeriksaan sumber dan jadwal dimulai.', 'info');
  }, [categoryMatched, visibleCount, health, library, notify, programmeGuide.refresh]);

  const openCategory = name => {
    if (name === 'Live Event') {
      navigate('live');
      return;
    }
    setPage('channels'); setCategory(name); setQuery(''); setStatusFilter('all'); setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const openSource = id => {
    setPage('channels'); setCategory('Semua'); setQuery(''); setSourceFilter(id); setStatusFilter('all'); setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const handleImport = source => {
    library.addSource(source); setImportState(null); openSource(source.id);
    notify(`${source.channels.length.toLocaleString('id-ID')} channel berhasil disimpan${source.skipped ? `; ${source.skipped} alamat tidak didukung dilewati` : ''}.`);
  };
  const handleLoadRecommendedPack = async () => {
    const res = await library.loadRecommendedPack();
    setImportState(null);
    if (res.added > 0) {
      notify(`${res.added} repositori berhasil disinkronkan (${res.totalChannels.toLocaleString('id-ID')} channel).`);
    } else {
      notify('Belum ada repositori tambahan yang dapat dimuat saat ini.', 'error');
    }
  };
  const refresh = async source => {
    if (refreshing) return;
    setRefreshing(source.id);
    try { const result = await library.refreshSource(source.id); notify(`Repositori diperbarui. ${result.channels.length} channel tersedia.`); }
    catch (error) { notify(error.message, 'error'); }
    finally { setRefreshing(null); }
  };
  const removeSource = source => setConfirmation({
    title: `Hapus ${source.name}?`, description: 'Playlist dan daftar channelnya akan dihapus dari perangkat ini. Anda dapat menambahkannya kembali kapan saja.', actionLabel: 'Hapus playlist',
    action: () => { library.removeSource(source.id); if (sourceFilter === source.id) setSourceFilter('all'); notify('Playlist dihapus dari perangkat ini.'); },
  });

  // Dense minimalist menu cards shown right on Home (zero images, fits 10–12 menus cleanly!)
  const quickMenus = useMemo(() => {
    const countMap = new Map(allCatalogCategories.map(item => [item.name, item.count]));
    const items = [
      { id: 'live', name: 'Live Event', sub: 'Acara & olahraga', count: liveHubChannels.length, icon: Radio, accent: 'live', action: () => navigate('live') },
      { id: 'TV Indonesia', name: 'TV Indonesia', sub: 'Nasional & daerah', count: countMap.get('TV Indonesia') || 0, icon: Tv, accent: 'green', action: () => openCategory('TV Indonesia') },
      { id: 'Sepak Bola', name: 'Sepak Bola', sub: 'Liga & timnas', count: countMap.get('Sepak Bola') || 0, icon: Trophy, accent: 'green', action: () => openCategory('Sepak Bola') },
      { id: 'Olahraga', name: 'Olahraga', sub: 'Arena & motorsport', count: (countMap.get('Olahraga') || 0) + (countMap.get('Badminton') || 0) + (countMap.get('Olahraga Voli') || 0), icon: Flame, accent: 'amber', action: () => openCategory('Olahraga') },
      { id: 'Berita', name: 'Berita 24 Jam', sub: 'Nasional & dunia', count: countMap.get('Berita') || 0, icon: Newspaper, accent: 'blue', action: () => openCategory('Berita') },
      { id: 'Film', name: 'Film & Sinema', sub: 'Bioskop & box office', count: countMap.get('Film') || 0, icon: Clapperboard, accent: 'purple', action: () => openCategory('Film') },
      { id: 'Hiburan', name: 'Hiburan', sub: 'Keluarga & komedi', count: countMap.get('Hiburan') || 0, icon: MonitorPlay, accent: 'green', action: () => openCategory('Hiburan') },
      { id: 'Anak-anak', name: 'Anak & Kartun', sub: 'Animasi & edukatif', count: countMap.get('Anak-anak') || 0, icon: Smile, accent: 'amber', action: () => openCategory('Anak-anak') },
      { id: 'Dokumenter', name: 'Dokumenter', sub: 'Sains & alam', count: countMap.get('Dokumenter') || 0, icon: Mountain, accent: 'blue', action: () => openCategory('Dokumenter') },
      { id: 'Musik', name: 'Musik & Radio', sub: 'Hits & konser', count: countMap.get('Musik') || 0, icon: Music2, accent: 'purple', action: () => openCategory('Musik') },
      { id: 'Religi', name: 'Religi', sub: 'Kajian & rohani', count: countMap.get('Religi') || 0, icon: Globe2, accent: 'green', action: () => openCategory('Religi') },
      { id: 'TV Internasional', name: 'Internasional', sub: 'Siaran mancanegara', count: countMap.get('TV Internasional') || 0, icon: Globe2, accent: 'blue', action: () => openCategory('TV Internasional') },
    ];
    return items.filter(item => item.id === 'live' || item.count > 0 || library.loading);
  }, [allCatalogCategories, liveHubChannels.length, library.loading]);

  const categoryTabs = page === 'live' ? (
    <div className="category-tabs" role="group" aria-label="Filter cabang Live Event">
      {liveDisciplineTabs.map(tab => {
        const Icon = tab.icon;
        return (
          <button type="button" key={tab.id} className={`category-tab ${liveDiscipline === tab.id ? 'active' : ''}`} aria-pressed={liveDiscipline === tab.id} onClick={() => startTransition(() => setLiveDiscipline(tab.id))}>
            <Icon size={15} />
            <span>{tab.label}</span>
            {tab.count > 0 && <em>{tab.count}</em>}
          </button>
        );
      })}
    </div>
  ) : (
    <div className="category-tabs" role="group" aria-label="Filter kategori">
      {(library.loading ? ['Semua', 'TV Indonesia', 'Live Event', 'Sepak Bola', 'Berita', 'Film', 'Anak-anak'].map(name => ({ name, count: 0 })) : categories).map(item => {
        const Icon = categoryIcons[item.name] || Tv;
        return (
          <button type="button" key={item.name} className={`category-tab ${category === item.name ? 'active' : ''}`} aria-pressed={category === item.name} onClick={() => startTransition(() => setCategory(item.name))}>
            <Icon size={15} />
            <span>{item.name}</span>
            {!library.loading && item.count > 0 && <em>{item.count}</em>}
          </button>
        );
      })}
    </div>
  );

  const statusToolbar = (library.loading || baseChannels.length > 0) && (
    <>
      <div className="status-filter-bar" role="group" aria-label="Filter respons sumber">
        <div className="status-filter-pills">
          <button type="button" className={`status-pill ${statusFilter === 'all' ? 'active' : ''}`} aria-pressed={statusFilter === 'all'} onClick={() => startTransition(() => setStatusFilter('all'))}>Semua <em>{library.loading ? '0' : categoryMatched.length}</em></button>
          <button type="button" className={`status-pill is-online ${statusFilter === 'online' ? 'active' : ''}`} aria-pressed={statusFilter === 'online'} onClick={() => startTransition(() => setStatusFilter('online'))}><i />Online <em>{library.loading ? '0' : statusCounts.online}</em></button>
          <button type="button" className={`status-pill is-offline ${statusFilter === 'offline' ? 'active' : ''}`} aria-pressed={statusFilter === 'offline'} onClick={() => startTransition(() => setStatusFilter('offline'))}><i />Offline <em>{library.loading ? '0' : statusCounts.offline}</em></button>
          <button type="button" className={`status-pill is-hide-toggle ${hideOffline ? 'active' : ''}`} aria-pressed={hideOffline} onClick={toggleHideOffline} title="Sembunyikan otomatis semua saluran yang terdeteksi Offline">
            <EyeOff size={12} />
            <span>Sembunyikan Offline</span>
          </button>
        </div>
        <div className="status-toolbar-actions">
          <button
            type="button"
            className={`status-recheck-button ${health.scanProgress.active ? 'is-scanning' : ''}`}
            onClick={handleBatchScan}
            title="Pindai berurutan saluran di daftar ini untuk memetakan Online / Offline"
          >
            {health.scanProgress.active ? <Square size={12} /> : <Radar size={13} />}
            <span>{health.scanProgress.active ? `Hentikan (${health.scanProgress.scanned}/${health.scanProgress.total})` : 'Pindai Saluran'}</span>
          </button>
          <button type="button" className="status-recheck-button" disabled={health.probing || health.scanProgress.active} onClick={() => health.recheckChannels(categoryMatched.slice(0, Math.min(visibleCount, liteMode ? 12 : 28)))} title="Periksa ulang status Online / Offline channel yang tampil">
            <RefreshCw size={13} className={health.probing ? 'spin' : ''} />
            <span>{health.probing ? 'Memverifikasi…' : 'Cek Ulang'}</span>
          </button>
        </div>
      </div>

      {health.scanProgress.active && (
        <div className="live-scanner-bar" role="status" aria-live="polite">
          <div className="live-scanner-info">
            <LoaderCircle size={14} className="spin" />
            <strong>Memindai Saluran Aktif ({health.scanProgress.scanned}/{health.scanProgress.total})</strong>
            <span className="scan-stat-online">{health.scanProgress.online} Online</span>
            <span className="scan-stat-offline">{health.scanProgress.offline} Offline</span>
          </div>
          <div className="live-scanner-track">
            <div className="live-scanner-fill" style={{ width: `${Math.min(100, Math.round((health.scanProgress.scanned / Math.max(1, health.scanProgress.total)) * 100))}%` }} />
          </div>
        </div>
      )}
    </>
  );

  const renderEmpty = () => {
    const Icon = query ? Search : page === 'favorites' ? Heart : page === 'history' ? History : page === 'live' ? Radio : ListVideo;
    const isFiltered = Boolean(query || category !== 'Semua' || liveDiscipline !== 'Semua' || liveCompetition !== 'all' || liveRepoFilter !== 'all' || sourceFilter !== 'all' || statusFilter !== 'all' || scheduleFilter !== 'all' || searchScope !== 'all' || hideOffline);
    const guideNeeded = (scheduleFilter !== 'all' || searchScope === 'programme') && guideStatus !== 'ready';
    const heading = query ? `Belum ketemu “${query}”` : isFiltered ? 'Belum ada siaran yang cocok dengan filter ini' : page === 'favorites' ? 'Yang favorit, lebih dekat.' : page === 'history' ? 'Cerita Anda dimulai di sini.' : page === 'live' ? 'Belum ada acara atau saluran olahraga yang cocok.' : 'Playlist Anda, tontonan Anda.';
    const description = guideNeeded ? 'Panduan acara belum tersedia atau sudah kedaluwarsa. Perbarui jadwal atau pilih Semua waktu.' : query || isFiltered ? 'Coba kata kunci lain, pilih Semua Sumber, atau ubah filter waktu dan status.' : page === 'favorites' ? 'Ketuk ikon hati pada channel untuk menyimpannya di sini.' : page === 'history' ? 'Channel yang berhasil Anda putar akan muncul di sini.' : page === 'live' ? 'Jadwal hanya ditampilkan jika ada data berwaktu yang cocok dengan saluran.' : 'Tambahkan playlist M3U atau M3U8 untuk mulai menjelajahi channel Anda.';
    return <div className="empty-state"><span className="empty-icon"><Icon size={30} /></span><h3>{heading}</h3><p>{description}</p><button type="button" className="button button-primary" onClick={() => {
      if (isFiltered) {
        setQuery(''); setCategory('Semua'); setLiveDiscipline('Semua'); setLiveCompetition('all'); setScheduleFilter('all'); setSearchScope('all'); setLiveRepoFilter('all'); setSourceFilter('all'); setStatusFilter('all');
        if (hideOffline) library.setSettings(prev => ({ ...prev, hideOffline: false }));
      } else if (page === 'favorites' || page === 'history' || page === 'live') navigate('channels');
      else setImportState({});
    }}>{isFiltered ? 'Reset semua filter' : page === 'favorites' || page === 'history' || page === 'live' ? 'Jelajahi semua channel' : 'Tambah playlist'}<ArrowRight size={16} /></button></div>;
  };

  // Program jadwal per channel di-cache: identitas array tetap sama selama
  // filter/jam tidak berubah, jadi React.memo pada kartu benar-benar bekerja.
  const programmeCache = useRef({ key: '', guide: null, map: new Map() });
  const programmesFor = useCallback(channel => {
    const cache = programmeCache.current;
    const key = `${scheduleFilter}|${searchScope}|${query}|${now}`;
    if (cache.key !== key || cache.guide !== guideProgrammeMap) {
      cache.key = key; cache.guide = guideProgrammeMap; cache.map = new Map();
    }
    const cached = cache.map.get(channel.id);
    if (cached) return cached;
    const all = guideProgrammeMap.get(channel.id) || [];
    const inWindow = scheduleFilter === 'all' ? all : all.filter(item => programmeStatus(item, now) === scheduleFilter);
    let result = inWindow;
    if (query.trim() && searchScope !== 'channel') {
      const matches = inWindow.filter(item => programmeMatchesQuery(item, query));
      if (matches.length) result = matches;
    }
    cache.map.set(channel.id, result);
    return result;
  }, [scheduleFilter, searchScope, query, now, guideProgrammeMap]);

  const renderPlaylists = () => <>
    <div className="playlist-stats"><div><span className="stat-icon"><FolderGit2 size={21} /></span><span><small>Repositori aktif</small><strong>{activeSources.length}<em> / {library.sources.length} repo</em></strong></span></div><div><span className="stat-icon"><Tv size={21} /></span><span><small>Channel tersedia</small><strong>{catalogChannels.length.toLocaleString('id-ID')}<em> channel unik</em></strong></span></div><div><span className="stat-icon"><RefreshCw size={20} /></span><span><small>Sinkronisasi terakhir</small><strong className="stat-text">{library.sources.length ? timeAgo(Math.max(...library.sources.map(source => source.updatedAt))) : 'Belum ada'}</strong></span></div></div>
    <div className="section-heading playlist-section-heading"><h2>Repositori &amp; Sumber Tontonan <span className="count-label">{library.sources.length}</span></h2><button type="button" className="text-button accent" disabled={Boolean(refreshing)} onClick={async () => { setRefreshing('pack'); try { await handleLoadRecommendedPack(); } finally { setRefreshing(null); } }}><Sparkles size={14} />{refreshing === 'pack' ? 'Menyinkronkan semua repo…' : `Muat lengkap ${EXAMPLE_SOURCES.length} repo (GeulisTV, Bone TV, Goblog TV+)`}</button></div>
    <div className="playlist-list">{library.sources.map(source => <article className={`source-card ${!source.enabled ? 'disabled-source' : ''} ${isFeaturedCommunityRepo(source) ? 'featured-repo-card' : ''}`} key={source.id}><div className="source-card-main"><span className="source-icon"><FolderGit2 size={24} /></span><div className="source-card-info"><div><h3>{source.name}</h3>{isFeaturedCommunityRepo(source) && <span className="repo-mini-badge">{sourceShortLabel(source)}</span>}<span className={`source-status ${source.syncing ? '' : source.lastError ? 'warning' : !source.enabled ? 'off' : ''}`}><i />{source.syncing ? 'Menyinkronkan…' : source.lastError ? 'Perlu disinkronkan' : source.enabled ? 'Aktif' : 'Nonaktif'}</span></div><p title={source.type === 'url' ? redactSource(source.url) : source.filename}>{source.type === 'url' ? <Link2 size={12} /> : <Upload size={12} />}{source.type === 'url' ? redactSource(source.url) : source.filename}</p><div className="source-details"><span><Tv size={13} />{source.syncing && !source.channels.length ? 'Memuat daftar channel…' : `${source.channels.length} channel`}</span><span><Clock3 size={13} />{timeAgo(source.updatedAt)}</span><span className="format-tag">{source.type === 'url' ? 'REPO M3U' : 'FILE LOKAL'}</span></div></div><div className="source-card-actions"><Toggle label={`${source.enabled ? 'Nonaktifkan' : 'Aktifkan'} ${source.name}`} checked={source.enabled} onChange={() => library.toggleSource(source.id)} /><button type="button" className="icon-button" aria-label={`Hapus playlist ${source.name}`} title="Hapus playlist" onClick={() => removeSource(source)}><Trash2 size={17} /></button></div></div>{source.lastError && !source.syncing && <div className="source-error"><AlertCircle size={15} />{source.lastError}{source.channels.length > 0 ? ' Daftar channel terakhir tetap disimpan.' : ''}</div>}<div className="source-card-footer"><span><ShieldCheck size={14} />{source.type === 'url' ? 'Tersanitasi HTTPS & siap multi-server' : 'Diimpor dari perangkat Anda'}</span><div>{source.type === 'url' && <button type="button" className="text-button" disabled={Boolean(refreshing) || Boolean(source.syncing)} onClick={() => refresh(source)}><RefreshCw size={14} className={refreshing === source.id || source.syncing ? 'spin' : ''} />{refreshing === source.id || source.syncing ? 'Menyinkronkan…' : 'Sinkronkan'}</button>}<button type="button" className="text-button accent" onClick={() => openSource(source.id)} disabled={!source.enabled || !source.channels.length}>Buka channel<ArrowRight size={15} /></button></div></div></article>)}</div>
    <button type="button" className="add-source-card" onClick={() => setImportState({})}><span><Plus size={24} /></span><div><strong>Tambahkan repositori GitHub atau playlist baru.</strong><p>Mendukung URL M3U/M3U8, GeulisTV, Bone TV, Goblog TV, unggah file, atau stream langsung.</p></div><ArrowRight size={20} /></button>
    <div className="playlist-disclaimer"><ShieldCheck size={19} /><p>Playlist berasal dari komunitas. Status Online berarti sumber merespons, bukan jaminan identitas, codec, hak siar, atau pemutaran.</p></div>
  </>;

  const sidebarCategoryList = showAllSidebarCategories ? allCatalogCategories : allCatalogCategories.slice(0, 8);
  const wibClockShort = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).format(now).replace('.', ':');
  const wibClockLive = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).format(now).replaceAll('.', ':');

  return <div className="app-shell">
    {sidebarOpen && <button type="button" className="sidebar-backdrop" aria-label="Tutup navigasi" onClick={() => setSidebarOpen(false)} />}
    <aside id="primary-sidebar" className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="Navigasi utama" aria-hidden={isMobile && !sidebarOpen} inert={isMobile && !sidebarOpen}>
      <div className="sidebar-header-row">
        <button type="button" className="brand" onClick={() => navigate('home')} aria-label="Putra beranda"><BrandMark /><span className="brand-word">PUTRA<i className="brand-a-tv" aria-hidden="true" /></span></button>
      </div>

      <div className="sidebar-section-label">MENU UTAMA</div>
      <nav className="main-nav" aria-label="Halaman utama">
        {[
          { id: 'home', icon: House },
          { id: 'live', icon: Radio, count: liveHubChannels.length, liveDot: true },
          { id: 'channels', icon: LayoutGrid, count: catalogChannels.length },
          { id: 'favorites', icon: Heart, count: favoriteChannels.length },
          { id: 'history', icon: History, count: historyChannels.length },
        ].map(item => (
          <button type="button"
            key={item.id}
            className={`nav-item ${page === item.id ? 'active' : ''} ${item.liveDot ? 'nav-item-live' : ''}`}
            onClick={() => navigate(item.id)}
            aria-current={page === item.id ? 'page' : undefined}
          >
            <item.icon size={18} strokeWidth={page === item.id ? 2.1 : 1.75} />
            <span>{pageNames[item.id]}</span>
            {item.liveDot && <i className="nav-live-pulse" aria-hidden="true" />}
            {item.count > 0 && <em>{item.count}</em>}
          </button>
        ))}
      </nav>

      {allCatalogCategories.length > 0 && <>
        <div className="sidebar-divider" />
        <div className="sidebar-section-label">KATEGORI SIARAN</div>
        <div className="sidebar-categories">
          {sidebarCategoryList.map(item => {
            const Icon = categoryIcons[item.name] || Tv;
            const isSelected = (item.name === 'Live Event' && page === 'live') || (page === 'channels' && category === item.name && sourceFilter === 'all');
            return (
              <button type="button" key={item.name} className={isSelected ? 'selected' : ''} onClick={() => openCategory(item.name)}>
                <Icon size={15} />
                <span>{item.name}</span>
                <em>{item.count}</em>
              </button>
            );
          })}
          {allCatalogCategories.length > 8 && (
            <button type="button" className="sidebar-expand-categories" onClick={() => setShowAllSidebarCategories(prev => !prev)}>
              <ChevronDown size={14} className={showAllSidebarCategories ? 'rotated' : ''} />
              <span>{showAllSidebarCategories ? 'Ringkas kategori' : `Semua kategori (${allCatalogCategories.length})`}</span>
            </button>
          )}
        </div>
      </>}

      {activeSources.length > 0 && <>
        <div className="sidebar-divider" />
        <div className="sidebar-section-label">REPOSITORI CEPAT</div>
        <div className="sidebar-categories sidebar-repos">
          {activeSources.slice(0, 5).map(src => (
            <button type="button"
              key={src.id}
              className={page === 'channels' && sourceFilter === src.id ? 'selected' : ''}
              onClick={() => openSource(src.id)}
            >
              <FolderGit2 size={14} />
              <span>{sourceShortLabel(src)}</span>
              <em>{src.channels.length}</em>
            </button>
          ))}
        </div>
      </>}

      <div className="sidebar-bottom">
        <div className="sidebar-divider sidebar-bottom-divider" />
        <div className="sidebar-section-label">PUSTAKA &amp; SISTEM</div>
        <button type="button" className="nav-item nav-item-accent" onClick={() => { setSidebarOpen(false); setImportState({}); }}>
          <Plus size={17} strokeWidth={2} />
          <span>Tambah Repo / M3U</span>
        </button>
        <button type="button" className={`nav-item ${page === 'playlists' ? 'active' : ''}`} onClick={() => navigate('playlists')} aria-current={page === 'playlists' ? 'page' : undefined}>
          <Layers size={18} strokeWidth={1.75} />
          <span>Kelola Repositori</span>
          {library.sources.length > 0 && <em>{activeSources.length}</em>}
        </button>
        <button type="button" className="nav-item" onClick={toggleQuickTheme} aria-label="Ganti tema gelap atau terang">
          {library.resolvedTheme === 'light' ? <Moon size={18} strokeWidth={1.75} /> : <Sun size={18} strokeWidth={1.75} />}
          <span>{library.resolvedTheme === 'light' ? 'Mode Gelap' : 'Mode Terang'}</span>
        </button>
        <button type="button" className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => navigate('settings')}>
          <Settings2 size={18} strokeWidth={1.75} />
          <span>Pengaturan</span>
        </button>
        <button type="button" className="nav-item" onClick={() => { setSidebarOpen(false); setHelpOpen(true); }}>
          <CircleHelp size={18} strokeWidth={1.75} />
          <span>Panduan &amp; Pintasan</span>
        </button>
      </div>
    </aside>

    <div className="main-shell">
      <header className="topbar">
        <div className="topbar-location">
          <button type="button" className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Buka navigasi" aria-expanded={sidebarOpen} aria-controls="primary-sidebar"><Menu size={21} /></button>
          <span className="desktop-breadcrumb">Putra<ChevronRight size={13} /></span>
          <strong>{pageNames[page]}</strong>
        </div>

        <SearchField initialQuery={query} inputRef={searchRef} onQuery={handleQueryChange} />

        <div className="topbar-right">
          <button
            type="button"
            className="topbar-theme-toggle"
            onClick={toggleQuickTheme}
            title={library.resolvedTheme === 'light' ? 'Beralih ke Mode Gelap' : 'Beralih ke Mode Terang'}
            aria-label={library.resolvedTheme === 'light' ? 'Aktifkan Mode Gelap' : 'Aktifkan Mode Terang'}
          >
            {library.resolvedTheme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            <span>{library.resolvedTheme === 'light' ? 'Gelap' : 'Terang'}</span>
          </button>

          <div className="topbar-add-menu" ref={addMenuRef}>
            <button type="button" className={`topbar-add-trigger ${addMenuOpen ? 'open' : ''}`} aria-label="Menu tambah playlist" aria-haspopup="menu" aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen(previous => !previous)}>
              <Plus size={15} /><span>Tambah</span><ChevronDown size={13} />
            </button>
            {addMenuOpen && (
              <div className="topbar-dropdown" role="menu" aria-label="Pilihan tambah playlist">
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'url' }); }}><Link2 size={15} /><div><strong>Dari URL / Repo GitHub</strong><small>Impor tautan M3U, GeulisTV, Bone TV, Goblog TV</small></div></button>
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'file' }); }}><FileUp size={15} /><div><strong>Unggah file lokal</strong><small>Pilih file .m3u / .m3u8 dari perangkat</small></div></button>
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'text' }); }}><ClipboardPaste size={15} /><div><strong>Tempel teks M3U</strong><small>Salin &amp; tempel daftar channel langsung</small></div></button>
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'channel' }); }}><Radio size={15} /><div><strong>Tambah stream langsung</strong><small>Masukkan satu URL siaran HLS / DASH</small></div></button>
                <div className="dropdown-divider" />
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); navigate('playlists'); }}><FolderGit2 size={15} /><div><strong>Kelola semua repositori</strong><small>{library.sources.length} sumber tersimpan</small></div></button>
              </div>
            )}
          </div>

          <div className="topbar-clock"><Clock3 size={15} /><span>{wibClockShort}<small>WIB</small></span></div>
          <span className="topbar-divider" />
          <button type="button" className="topbar-profile" title="Pengaturan & tema" aria-label="Buka pengaturan" onClick={() => navigate('settings')}><Settings2 size={15} /></button>
        </div>
      </header>

      <main className={`main-content page-${page}`}>
        {page === 'home' ? (
          <section className="home-minimal-hub" aria-label="Menu cepat dan kontrol utama">
            <div className="home-hub-header">
              <div className="home-hub-title">
                <span className="eyebrow">PUTRA MINIMALIS · MULTI-REPOSITORI AKTIF</span>
                <h1>Semua menu &amp; saluran langsung di depan mata<span className="accent-text">.</span></h1>
              </div>
              <div className="home-quick-actions">
                <button
                  type="button"
                  className="button button-primary button-compact"
                  disabled={library.loading || !featured}
                  onClick={() => featured ? playChannel(featured) : setImportState({})}
                >
                  {library.loading ? <LoaderCircle size={15} className="spin" /> : <Play size={15} fill="currentColor" />}
                  <span>{featured ? `Putar: ${featured.name}` : 'Mulai Tonton'}</span>
                </button>
                {lastWatchedChannel && (
                  <button type="button" className="button button-secondary button-compact" onClick={() => playChannel(lastWatchedChannel)} title={`Lanjutkan ${lastWatchedChannel.name}`}>
                    <History size={14} />
                    <span>Lanjut: {lastWatchedChannel.name}</span>
                  </button>
                )}
                <button type="button" className="button button-secondary button-compact" disabled={library.loading || !catalogChannels.length} onClick={playRandomOnline} title="Putar saluran Online secara acak">
                  <Shuffle size={14} />
                  <span>Acak Online</span>
                </button>
                <button type="button" className="button button-secondary button-compact" onClick={() => navigate('live')}>
                  <Radio size={14} />
                  <span>Live Event ({liveHubChannels.length})</span>
                </button>
              </div>
            </div>

            <div className="minimal-menu-grid" role="navigation" aria-label="Menu kategori cepat">
              {quickMenus.map(item => {
                const Icon = item.icon;
                const isCurrentCat = item.id !== 'live' && category === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`minimal-menu-tile accent-${item.accent} ${isCurrentCat ? 'active' : ''}`}
                    onClick={item.action}
                  >
                    <span className="minimal-tile-icon"><Icon size={17} /></span>
                    <div className="minimal-tile-text">
                      <strong>{item.name}</strong>
                      <small>{item.sub}</small>
                    </div>
                    <em className="minimal-tile-count">{library.loading ? '…' : item.count}</em>
                  </button>
                );
              })}
            </div>

            <div className="repo-switcher-bar" role="group" aria-label="Filter cepat repositori">
              <span className="repo-bar-label"><FolderGit2 size={14} />Repositori:</span>
              <div className="repo-pills-scroll">
                <button
                  type="button"
                  className={`repo-pill ${sourceFilter === 'all' ? 'active' : ''}`}
                  aria-pressed={sourceFilter === 'all'}
                  onClick={() => setSourceFilter('all')}
                >
                  <span>Semua Repo</span>
                  <em>{catalogChannels.length}</em>
                </button>
                {activeSources.map(src => (
                  <button
                    key={src.id}
                    type="button"
                    className={`repo-pill ${sourceFilter === src.id ? 'active' : ''} ${isFeaturedCommunityRepo(src) ? 'is-community' : ''}`}
                    aria-pressed={sourceFilter === src.id}
                    onClick={() => setSourceFilter(prev => (prev === src.id ? 'all' : src.id))}
                    title={src.name}
                  >
                    <span>{sourceShortLabel(src)}</span>
                    <em>{src.channels.length}</em>
                  </button>
                ))}
                <button type="button" className="repo-pill repo-pill-manage" onClick={() => navigate('playlists')}>
                  <Plus size={12} />
                  <span>Kelola ({library.sources.length}/{EXAMPLE_SOURCES.length})</span>
                </button>
              </div>
            </div>
          </section>
        ) : (
          <div className="page-heading">
            <div>
              <p className="eyebrow">
                {page === 'live' ? 'PANDUAN ACARA KOMUNITAS' : page === 'favorites' ? 'KOLEKSI PERSONAL ANDA' : page === 'history' ? 'LANJUTKAN MOMEN ANDA' : page === 'playlists' ? 'MULTI-REPOSITORI TERINTEGRASI' : page === 'settings' ? 'SESUAI CARA ANDA' : 'KATALOG SIARAN RAPI'}
              </p>
              <h1>
                {page === 'live' ? <>Acara &amp; Olahraga<span className="accent-text">.</span></>
                  : page === 'favorites' ? 'Selalu ada tempat untuk favorit.'
                  : page === 'history' ? 'Kembali ke tontonan terakhir.'
                  : page === 'playlists' ? 'Repositori & playlist dalam satu kendali.'
                  : page === 'settings' ? 'Ringan, rapi, sesuai keinginan Anda.'
                  : query ? <>Hasil pencarian<span className="accent-text">.</span></>
                  : <>Semua channel, satu layar<span className="accent-text">.</span></>}
              </h1>
              <p className="page-subtitle">
                {page === 'live' ? `${guideProgrammeMap.size} saluran memiliki jadwal yang cocok; ${liveHubChannels.length.toLocaleString('id-ID')} saluran acara dan olahraga tersedia untuk dijelajahi.`
                  : page === 'favorites' ? 'Channel pilihan Anda, tinggal satu ketukan.'
                  : page === 'history' ? 'Temukan kembali channel yang sudah Anda nikmati.'
                  : page === 'playlists' ? 'Aktifkan atau sinkronkan Bone TV, Geulis TV, Goblog TV, Nusantara, atau tambahkan M3U pribadi.'
                  : page === 'settings' ? 'Atur tema Gelap/Terang, sembunyikan Offline otomatis, kualitas video, dan privasi.'
                  : query ? `${filtered.length} channel ditemukan untuk “${query}”.`
                  : `Jelajahi ${catalogChannels.length.toLocaleString('id-ID')} channel terklasifikasi rapi dari ${activeSources.length} repositori aktif.`}
              </p>
            </div>
            {page === 'live' ? (
              <button type="button" className="button button-primary add-playlist-button" disabled={library.liveSyncing || health.probing} onClick={handleRealtimeRefreshNow}>
                <RefreshCw size={16} className={library.liveSyncing || health.probing ? 'spin' : ''} />
                <span>{library.liveSyncing || health.probing ? 'Memperbarui…' : 'Perbarui sumber'}</span>
              </button>
            ) : page !== 'settings' && (
              <button type="button" className="button button-primary add-playlist-button" onClick={() => setImportState({})}>
                <Plus size={18} />
                <span>Tambah repo / M3U</span>
              </button>
            )}
          </div>
        )}

        {library.storageError && <div className="inline-alert warning storage-alert" role="alert"><AlertCircle size={18} /><span>Penyimpanan browser penuh atau diblokir. Perubahan sesi ini mungkin tidak tersimpan saat halaman ditutup.</span></div>}
        {library.bootstrapError && <div className="inline-alert error bootstrap-alert" role="alert"><AlertCircle size={18} /><div><strong>Repositori bawaan belum dapat dimuat.</strong><p>{library.bootstrapError}</p></div><button type="button" className="text-button" onClick={library.loadDefault} disabled={library.loading}><RefreshCw size={15} />Coba lagi</button></div>}
        {/\bantv\b/i.test(query) && (
          <aside className="antv-notice" role="status">
            <AlertCircle size={18} />
            <div><strong>ANTV belum tersedia sebagai stream bawaan yang terverifikasi.</strong><p>Tautan lama ternyata menampilkan CGTN dan telah dinonaktifkan. <a href="https://www.vidio.com/live/782-antv" target="_blank" rel="noopener noreferrer">Buka halaman resmi ANTV di Vidio</a>; login atau ketentuan layanan dapat berlaku.</p></div>
          </aside>
        )}

        {page === 'live' && (
          <>
            <section className="live-realtime-banner" aria-label="Status pembaruan sumber acara">
              <div className="live-realtime-left">
                <span className="live-realtime-pill"><i />SUMBER ACARA</span>
                <div>
                  <strong>Daftar playlist &amp; panduan · {wibClockLive} WIB</strong>
                  <p>Pembaruan playlist dicoba berkala · Sinkronisasi berhasil terakhir: {library.lastLiveSyncAt ? timeAgo(library.lastLiveSyncAt) : 'belum ada dalam sesi ini'}</p>
                  {communityEventSource && <p>Acara komunitas Xoilac: {communityEventSource.syncing ? 'memuat playlist' : communityEventSource.lastError ? 'pembaruan gagal; daftar lama akan disembunyikan' : communityEventSource.channels.length ? `playlist diambil ${timeAgo(communityEventSource.updatedAt)}` : 'belum ada daftar yang dapat ditampilkan'}. Jadwal tidak memastikan isi siaran atau hak siar.</p>}
                </div>
              </div>
              <div className="live-realtime-stats">
                <span className="live-stat-chip is-online"><b>{statusCounts.online}</b> Sumber merespons</span>
                <span className="live-stat-chip"><b>{categoryMatched.length}</b> Saluran</span>
              </div>
            </section>

            <div className="repo-switcher-bar live-source-bar" role="group" aria-label="Filter sumber Live Event Bone TV, Geulis TV, dan Goblog TV">
              <span className="repo-bar-label"><FolderGit2 size={14} />Sumber Live:</span>
              <div className="repo-pills-scroll">
                {liveRepoTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    className={`repo-pill ${liveRepoFilter === tab.id ? 'active' : ''} ${tab.id !== 'all' && tab.id !== 'other' ? 'is-community' : ''}`}
                    aria-pressed={liveRepoFilter === tab.id}
                    onClick={() => setLiveRepoFilter(tab.id)}
                  >
                    <span>{tab.label}</span>
                    <em>{tab.match > 0 ? `${tab.match} event · ${tab.total}` : tab.total}</em>
                  </button>
                ))}
              </div>
            </div>

            <div className="repo-switcher-bar live-competition-bar" role="group" aria-label="Filter kompetisi Live Event">
              <span className="repo-bar-label"><Trophy size={14} />Kompetisi:</span>
              <div className="repo-pills-scroll">
                {liveCompetitionTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    className={`repo-pill ${liveCompetition === tab.id ? 'active' : ''}`}
                    aria-pressed={liveCompetition === tab.id}
                    title={tab.hint || undefined}
                    onClick={() => startTransition(() => setLiveCompetition(tab.id))}
                  >
                    <span>{tab.label}</span>
                    <em>{tab.count}</em>
                  </button>
                ))}
              </div>
            </div>
            {activeCompetition && (
              <p className="live-competition-note" role="status">
                <strong>{activeCompetition.label}</strong> · {activeCompetition.hint}. {categoryMatched.length > 0
                  ? `${categoryMatched.length} saluran cocok; kanal penyiar ditandai, jadwal tidak dijamin.`
                  : 'Belum ada server aktif untuk kompetisi ini di sumber Anda. Listing pertandingan biasanya masuk sendiri 1–3 jam sebelum kickoff; coba “Semua Kompetisi” atau perbarui sumber.'}
              </p>
            )}
          </>
        )}

        {['home', 'live', 'channels', 'favorites', 'history'].includes(page) && (
          <section className="channels-section">
            <Suspense fallback={null}><ProgrammeGuide guide={programmeGuide} status={guideStatus} scheduleFilter={scheduleFilter} searchScope={searchScope} onScheduleFilter={setScheduleFilter} onSearchScope={setSearchScope} /></Suspense>
            {categoryTabs}
            {statusToolbar}
            <div className="section-heading">
              <div className="section-heading-title">
                <h2>
                  {page === 'home' ? (category === 'Semua' ? (sourceFilter === 'all' ? 'Jelajahi saluran' : `Koleksi ${sourceShortLabel(activeSources.find(s => s.id === sourceFilter))}`) : `Pilihan ${category}`)
                    : page === 'live' ? (liveDiscipline === 'Semua' ? 'Semua Acara & Olahraga' : liveDiscipline === 'Match' ? 'Kanal Event' : liveDiscipline)
                    : page === 'favorites' ? 'Favorit Anda'
                    : page === 'history' ? 'Baru saja ditonton'
                    : category === 'Semua' ? 'Jelajahi channel' : category}
                </h2>
                {page === 'home' ? <span className="section-subtitle">{filtered.length} saluran tersedia · Online diprioritaskan di atas</span> : <span className="count-label">{filtered.length}</span>}
              </div>
              {page === 'home' ? (
                <div className="home-heading-actions">
                  {sourceFilter !== 'all' && (
                    <button type="button" className="text-button" onClick={() => setSourceFilter('all')}>Reset repo</button>
                  )}
                  <button type="button" className="text-button see-all" onClick={() => { setPage('channels'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Semua ({filtered.length})<ArrowRight size={16} /></button>
                </div>
              ) : (
                <div className="channel-toolbar">
                  <div className="source-select-wrap">
                    <FolderGit2 size={15} />
                    <select aria-label="Filter playlist" value={sourceFilter} onChange={event => startTransition(() => setSourceFilter(event.target.value))}>
                      <option value="all">Semua repositori ({activeSources.length})</option>
                      {activeSources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
                    </select>
                  </div>
                  <div className="sort-select-wrap">
                    <ArrowDownUp size={14} />
                    <select aria-label="Urutkan channel" value={sort} onChange={event => startTransition(() => setSort(event.target.value))}>
                      <option value="recommended">{page === 'history' ? 'Terbaru' : page === 'live' ? 'Online Teratas' : 'Pilihan'}</option>
                      <option value="az">Nama A–Z</option>
                      <option value="za">Nama Z–A</option>
                    </select>
                  </div>
                  <div className="view-switch" role="group" aria-label="Tampilan channel">
                    <button type="button" className={library.view === 'grid' ? 'active' : ''} onClick={() => library.setView('grid')} aria-label="Tampilan grid" aria-pressed={library.view === 'grid'}><LayoutGrid size={16} /></button>
                    <button type="button" className={library.view === 'list' ? 'active' : ''} onClick={() => library.setView('list')} aria-label="Tampilan daftar" aria-pressed={library.view === 'list'}><List size={17} /></button>
                  </div>
                </div>
              )}
            </div>
            {filtered.length || library.loading ? (
              <ChannelGrid
                channels={visibleCards}
                home={page === 'home'}
                listView={library.view === 'list'}
                loading={library.loading}
                favoriteSet={favoriteSet}
                statuses={health.statuses}
                showQuality={library.settings.showQuality}
                historyMode={page === 'history'}
                onFavorite={toggleFavorite}
                onPlay={playChannel}
                onWarm={warmChannelToken}
                onRecheck={handleRecheckChannel}
                programmesFor={programmesFor}
                now={now}
              />
            ) : renderEmpty()}
            {page !== 'home' && filtered.length > visibleCount && (
              <div className="load-more" ref={loadMoreRef}>
                <p>Menampilkan {visibleCount} dari {filtered.length} channel</p>
                <button type="button" className="button button-secondary" onClick={() => setVisibleCount(previous => previous + cardBatch)}>Tampilkan lebih banyak<ChevronDown size={16} /></button>
              </div>
            )}
            {page === 'history' && historyChannels.length > 0 && (
              <div className="history-clear">
                <button type="button" className="text-button" onClick={() => setConfirmation({ title: 'Bersihkan riwayat menonton?', description: 'Riwayat akan dihapus dari perangkat ini. Channel dan playlist tetap tersimpan.', actionLabel: 'Bersihkan riwayat', action: () => { library.setHistory([]); notify('Riwayat menonton dibersihkan.'); } })}><Trash2 size={14} />Bersihkan riwayat</button>
              </div>
            )}
          </section>
        )}

        {page === 'playlists' && renderPlaylists()}
        {page === 'settings' && (
          <Suspense fallback={null}>
            <SettingsPanel
              library={library}
              hideOffline={hideOffline}
              setConfirmation={setConfirmation}
              notify={notify}
              perfPreference={perfPreference}
              setPerfPreference={setPerfPreference}
              deviceClass={deviceClass}
              onHelp={() => setHelpOpen(true)}
            />
          </Suspense>
        )}
        <footer className="main-footer"><span><strong>tivora.</strong>Minimalis · Multi-Repo · Hemat RAM.</span><span><ShieldCheck size={13} />Daftar komunitas · ketersediaan dan identitas dapat berubah.</span></footer>
      </main>

      <nav className="mobile-bottom-nav" aria-label="Navigasi cepat seluler">
        <button type="button" className={page === 'home' ? 'active' : ''} onClick={() => navigate('home')} aria-current={page === 'home' ? 'page' : undefined}><House size={19} /><span>Beranda</span></button>
        <button type="button" className={`mobile-nav-live ${page === 'live' ? 'active' : ''}`} onClick={() => navigate('live')} aria-current={page === 'live' ? 'page' : undefined}><Radio size={19} /><span>Live Event</span></button>
        <button type="button" className={page === 'channels' ? 'active' : ''} onClick={() => navigate('channels')} aria-current={page === 'channels' ? 'page' : undefined}><LayoutGrid size={19} /><span>Channel</span></button>
        <button type="button" className={page === 'favorites' ? 'active' : ''} onClick={() => navigate('favorites')} aria-current={page === 'favorites' ? 'page' : undefined}><Heart size={19} /><span>Favorit</span></button>
        <button type="button" className={sidebarOpen || ['playlists', 'settings'].includes(page) ? 'active' : ''} onClick={() => setSidebarOpen(prev => !prev)}><Menu size={19} /><span>Menu</span></button>
      </nav>
    </div>

    {importState && <ImportDialog onClose={() => setImportState(null)} onImported={handleImport} onLoadRecommendedPack={handleLoadRecommendedPack} initialSource={importState} />}
    {playerChannel && <Suspense fallback={<div className="player-lazy-loading"><LoaderCircle className="spin" size={30} /><span>Menyiapkan pemutar…</span></div>}><Player channel={playerChannel} communityListingStale={staleActiveCommunity} channels={recommended} favorites={library.favorites} healthStatuses={health.statuses} onHealthUpdate={health.markChannelStatus} onProbeAlternates={health.probeTargetsQuietly} onFavorite={toggleFavorite} onPlay={selectChannelDirect} onClose={() => setActiveChannel(null)} settings={library.settings} channelQualities={library.channelQualities} onChannelQuality={library.setChannelQuality} onGlobalQuality={library.applyGlobalQuality} onSettings={library.setSettings} onWatched={library.markWatched} notify={notify} /></Suspense>}
    {helpOpen && <Suspense fallback={null}><HelpDialog onClose={() => setHelpOpen(false)} /></Suspense>}
    {confirmation && <Modal title={confirmation.title} description={confirmation.description} onClose={() => setConfirmation(null)} className="confirm-modal"><div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setConfirmation(null)}>Batal</button><button type="button" className="button button-danger" onClick={() => { confirmation.action(); setConfirmation(null); }}><Trash2 size={16} />{confirmation.actionLabel}</button></div></Modal>}
    <div className="toast-stack" aria-live="polite">{toasts.map(toast => <div key={toast.id} className={`toast toast-${toast.type}`} role="status">{toast.type === 'success' ? <CheckCircle2 size={18} /> : toast.type === 'error' ? <AlertCircle size={18} /> : <CircleHelp size={18} />}<span>{toast.message}</span><button type="button" className="tiny-button" aria-label="Tutup notifikasi" onClick={() => setToasts(previous => previous.filter(item => item.id !== toast.id))}><X size={15} /></button></div>)}</div>
  </div>;
}
