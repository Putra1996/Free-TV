import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDownUp, ArrowRight, ArrowUpRight, Check, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Clapperboard, ClipboardPaste, Clock3, Compass, FileUp, Film, Flame, Globe2, Heart, History, House, Keyboard, LayoutGrid, Link2, List, ListVideo, LoaderCircle, Menu, MonitorPlay, Mountain, Music2, Newspaper, Play, Plus, Radio, RefreshCw, Search, Settings2, ShieldCheck, Smile, Sparkles, Trash2, Trophy, Tv, Upload, Volleyball, Wifi, X } from 'lucide-react';
import ChannelCard, { ChannelSkeleton, navigateChannelGrid } from './components/ChannelCard.jsx';
import ChannelLogo from './components/ChannelLogo.jsx';
import ImportDialog from './components/ImportDialog.jsx';
import Modal from './components/Modal.jsx';
import StreamingSettings from './components/StreamingSettings.jsx';
import { useChannelHealth } from './lib/channel-health.js';
import { categoryOrder, sortRecommended, timeAgo, useLibrary } from './lib/library.js';
import { PlaybackClient } from './lib/playback-client.js';
import { assetUrl } from './lib/runtime.js';
import { EXAMPLE_SOURCES, redactSource } from '../lib/playlist.mjs';

const sharedPrefetchClient = new PlaybackClient();
let playerPreloaded = false;
const preloadPlayer = () => { if (!playerPreloaded) { playerPreloaded = true; import('./components/Player.jsx').catch(() => {}); } };
const Player = lazy(() => import('./components/Player.jsx'));
const pageNames = { home: 'Beranda', channels: 'Semua channel', favorites: 'Favorit', history: 'Terakhir ditonton', playlists: 'Playlist saya', settings: 'Pengaturan' };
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
  Dewasa: MonitorPlay,
};

function BrandMark({ small = false }) {
  return <span className={`brand-mark ${small ? 'small' : ''}`} aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="m11 6 5 4 5-4M8 11h16a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V14a3 3 0 0 1 3-3Z" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /><path d="m13 16 7 4-7 4v-8Z" fill="currentColor" /></svg></span>;
}

function Toggle({ checked, onChange, label }) {
  return <button type="button" className={`toggle ${checked ? 'on' : ''}`} role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}><span /></button>;
}

export default function App() {
  const library = useLibrary();
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 800px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 800px)');
    const update = event => setIsMobile(event.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [page, setPage] = useState('home');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('Semua');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sort, setSort] = useState('recommended');
  const [visibleCount, setVisibleCount] = useState(48);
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
  const toastTimers = useRef([]);
  const favoriteSet = useMemo(() => new Set(library.favorites), [library.favorites]);
  const channelById = useMemo(() => new Map(library.channels.map(channel => [channel.id, channel])), [library.channels]);
  const favoriteChannels = useMemo(() => library.channels.filter(channel => favoriteSet.has(channel.id)), [library.channels, favoriteSet]);
  const historyChannels = useMemo(() => library.history.map(item => { const channel = channelById.get(item.id); return channel ? { ...channel, watchedAt: item.at } : null; }).filter(Boolean), [channelById, library.history]);
  const activeSources = library.sources.filter(source => source.enabled);
  const hasModal = Boolean(importState || activeChannel || helpOpen || confirmation);

  const notify = useCallback((message, type = 'success') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts(previous => [...previous.slice(-2), { id, message, type }]);
    const timer = setTimeout(() => setToasts(previous => previous.filter(item => item.id !== id)), type === 'error' ? 6500 : 4200);
    toastTimers.current.push(timer);
  }, []);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => { clearInterval(interval); toastTimers.current.forEach(clearTimeout); };
  }, []);

  const navigate = useCallback(next => {
    setPage(next); setQuery(''); setCategory('Semua'); setSourceFilter('all'); setStatusFilter('all'); setVisibleCount(48); setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const listener = event => {
      if (hasModal) return;
      const typing = event.target.matches('input, textarea, select');
      if ((event.key === '/' && !typing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
        event.preventDefault(); searchRef.current?.focus();
      }
      if (event.key.toLowerCase() === 'n' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault(); setAddMenuOpen(false); setImportState({});
      }
      if (event.key === 'Escape') { setQuery(''); setSidebarOpen(false); setAddMenuOpen(false); searchRef.current?.blur(); }
    };
    const closeDropdown = event => {
      if (addMenuRef.current && !addMenuRef.current.contains(event.target)) setAddMenuOpen(false);
    };
    document.addEventListener('keydown', listener);
    document.addEventListener('mousedown', closeDropdown);
    return () => { document.removeEventListener('keydown', listener); document.removeEventListener('mousedown', closeDropdown); };
  }, [hasModal]);

  useEffect(() => { setVisibleCount(48); }, [category, query, sourceFilter, statusFilter, page]);

  const baseChannels = useMemo(() => {
    const base = page === 'favorites' ? favoriteChannels : page === 'history' ? historyChannels : library.channels;
    return sourceFilter === 'all' ? base : base.filter(channel => channel.sourceIds.includes(sourceFilter));
  }, [page, favoriteChannels, historyChannels, library.channels, sourceFilter]);

  const categories = useMemo(() => {
    const counts = new Map();
    for (const channel of baseChannels) counts.set(channel.category, (counts.get(channel.category) || 0) + 1);
    const list = [...counts.keys()].sort((a, b) => {
      const first = categoryOrder.indexOf(a); const second = categoryOrder.indexOf(b);
      return (first < 0 ? 99 : first) - (second < 0 ? 99 : second);
    });
    return [{ name: 'Semua', count: baseChannels.length }, ...list.map(name => ({ name, count: counts.get(name) }))];
  }, [baseChannels]);

  const categoryMatched = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return baseChannels.filter(channel => (category === 'Semua' || channel.category === category) && (!q || `${channel.name} ${channel.category} ${channel.group || ''}`.toLocaleLowerCase().includes(q)));
  }, [baseChannels, category, query]);

  const probeTargets = useMemo(
    () => (['home', 'channels', 'favorites', 'history'].includes(page) ? categoryMatched.slice(0, page === 'home' ? 18 : Math.min(visibleCount, 48)) : []),
    [page, categoryMatched, visibleCount],
  );
  const health = useChannelHealth(probeTargets);

  const recommended = useMemo(() => sortRecommended(library.channels, health.statuses), [library.channels, health.statuses]);
  const featured = recommended.find(channel => health.statuses[channel.id] === 'online') || recommended.find(channel => channel.category === 'TV Indonesia' || channel.category === 'Dokumenter') || recommended[0];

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
    let result = statusFilter === 'all'
      ? categoryMatched
      : categoryMatched.filter(channel => health.statuses[channel.id] === statusFilter);
    if (sort === 'az') result = [...result].sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'za') result = [...result].sort((a, b) => b.name.localeCompare(a.name));
    else if (page !== 'history') result = sortRecommended(result, health.statuses);
    return result;
  }, [categoryMatched, statusFilter, sort, page, health.statuses]);

  const toggleFavorite = useCallback(id => {
    const wasFavorite = favoriteSet.has(id);
    library.toggleFavorite(id);
    notify(wasFavorite ? 'Channel dihapus dari favorit.' : 'Channel ditambahkan ke favorit.');
  }, [favoriteSet, library.toggleFavorite, notify]);

  const playChannel = useCallback(channel => setActiveChannel(channel), []);
  const warmChannelToken = useCallback(channel => {
    preloadPlayer();
    if (channel?.url) sharedPrefetchClient.prefetch(channel);
  }, []);
  const openCategory = name => { setPage('channels'); setCategory(name); setQuery(''); setSourceFilter('all'); setStatusFilter('all'); setSidebarOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const openSource = id => { setPage('channels'); setCategory('Semua'); setQuery(''); setSourceFilter(id); setStatusFilter('all'); setSidebarOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const handleImport = source => {
    library.addSource(source); setImportState(null); openSource(source.id);
    notify(`${source.channels.length.toLocaleString('id-ID')} channel berhasil disimpan${source.skipped ? `; ${source.skipped} alamat tidak didukung dilewati` : ''}.`);
  };
  const handleLoadRecommendedPack = async () => {
    const res = await library.loadRecommendedPack();
    setImportState(null);
    if (res.added > 0) {
      notify(`${res.added} playlist rekomendasi berhasil dimuat (${res.totalChannels.toLocaleString('id-ID')} channel).`);
    } else {
      notify('Belum ada playlist tambahan yang dapat dimuat saat ini.', 'error');
    }
  };
  const refresh = async source => {
    if (refreshing) return;
    setRefreshing(source.id);
    try { const result = await library.refreshSource(source.id); notify(`Playlist diperbarui. ${result.channels.length} channel tersedia.`); }
    catch (error) { notify(error.message, 'error'); }
    finally { setRefreshing(null); }
  };
  const removeSource = source => setConfirmation({
    title: `Hapus ${source.name}?`, description: 'Playlist dan daftar channelnya akan dihapus dari perangkat ini. Anda dapat menambahkannya kembali kapan saja.', actionLabel: 'Hapus playlist',
    action: () => { library.removeSource(source.id); if (sourceFilter === source.id) setSourceFilter('all'); notify('Playlist dihapus dari perangkat ini.'); },
  });

  const categoryTabs = <div className="category-tabs" role="group" aria-label="Filter kategori">{(library.loading ? ['Semua', 'TV Indonesia', 'Live Event', 'Sepak Bola', 'Olahraga Voli', 'Badminton', 'Berita'].map(name => ({ name, count: 0 })) : categories).map(item => {
    const Icon = categoryIcons[item.name] || Tv;
    return <button key={item.name} className={`category-tab ${category === item.name ? 'active' : ''}`} aria-pressed={category === item.name} onClick={() => setCategory(item.name)}><Icon size={16} /><span>{item.name}</span>{!library.loading && item.count > 0 && <em>{item.count}</em>}</button>;
  })}</div>;

  const statusToolbar = !library.loading && baseChannels.length > 0 && (
    <div className="status-filter-bar" role="group" aria-label="Filter status siaran">
      <div className="status-filter-pills">
        <button type="button" className={`status-pill ${statusFilter === 'all' ? 'active' : ''}`} aria-pressed={statusFilter === 'all'} onClick={() => setStatusFilter('all')}>Semua <em>{categoryMatched.length}</em></button>
        <button type="button" className={`status-pill is-online ${statusFilter === 'online' ? 'active' : ''}`} aria-pressed={statusFilter === 'online'} onClick={() => setStatusFilter('online')}><i />Online <em>{statusCounts.online}</em></button>
        <button type="button" className={`status-pill is-offline ${statusFilter === 'offline' ? 'active' : ''}`} aria-pressed={statusFilter === 'offline'} onClick={() => setStatusFilter('offline')}><i />Offline <em>{statusCounts.offline}</em></button>
      </div>
      <button type="button" className="status-recheck-button" disabled={health.probing} onClick={() => health.recheckChannels(categoryMatched.slice(0, Math.min(visibleCount, 48)))} title="Periksa ulang status Online / Offline channel yang tampil">
        <RefreshCw size={13} className={health.probing ? 'spin' : ''} />
        <span>{health.probing ? 'Memeriksa status…' : 'Cek status'}</span>
      </button>
    </div>
  );

  const renderEmpty = () => {
    const Icon = query ? Search : page === 'favorites' ? Heart : page === 'history' ? History : ListVideo;
    const isFiltered = Boolean(query || category !== 'Semua' || sourceFilter !== 'all' || statusFilter !== 'all');
    return <div className="empty-state"><span className="empty-icon"><Icon size={30} /></span><h3>{query ? `Belum ketemu “${query}”` : isFiltered ? 'Belum ada channel di sini' : page === 'favorites' ? 'Yang favorit, lebih dekat.' : page === 'history' ? 'Cerita Anda dimulai di sini.' : 'Playlist Anda, tontonan Anda.'}</h3><p>{query || isFiltered ? 'Coba kata kunci lain atau pilih kategori, status, dan playlist berbeda.' : page === 'favorites' ? 'Ketuk ikon hati pada channel untuk menyimpannya di sini.' : page === 'history' ? 'Channel yang berhasil Anda putar akan muncul di sini. Siap menemukan tontonan pertama?' : 'Tambahkan playlist M3U atau M3U8 untuk mulai menjelajahi channel Anda.'}</p><button className="button button-primary" onClick={() => {
      if (isFiltered) { setQuery(''); setCategory('Semua'); setSourceFilter('all'); setStatusFilter('all'); }
      else if (page === 'favorites' || page === 'history') navigate('channels');
      else setImportState({});
    }}>{isFiltered ? 'Hapus filter' : page === 'favorites' || page === 'history' ? 'Jelajahi channel' : 'Tambah playlist'}<ArrowRight size={16} /></button></div>;
  };

  const renderCards = (limit, home = false) => <div className={`channel-grid ${!home && library.view === 'list' ? 'list-view' : ''} ${home ? 'home-channel-grid' : ''}`} onKeyDown={navigateChannelGrid}>
    {library.loading ? Array.from({ length: 6 }, (_item, index) => <ChannelSkeleton key={index} />) : filtered.slice(0, limit).map(channel => <ChannelCard key={channel.id} channel={channel} favorite={favoriteSet.has(channel.id)} healthStatus={health.statuses[channel.id]} onFavorite={toggleFavorite} onPlay={playChannel} onWarm={warmChannelToken} showQuality={library.settings.showQuality} watchedAt={page === 'history' && channel.watchedAt ? timeAgo(channel.watchedAt) : null} />)}
  </div>;

  const renderSettings = () => <div className="settings-layout">
    <div className="settings-main">
      <StreamingSettings settings={library.settings} sources={library.sources} channelQualities={library.channelQualities} onSettings={library.setSettings} onChannelQuality={library.setChannelQuality} onGlobalQuality={library.applyGlobalQuality} confirm={setConfirmation} notify={notify} />
      <section className="settings-card"><div className="settings-card-heading"><span><MonitorPlay size={21} /></span><div><h2>Pemutaran</h2><p>Atur pengalaman menonton yang paling nyaman.</p></div></div>
        <div className="setting-row"><div><strong>Putar otomatis</strong><p>Langsung putar setelah Anda memilih channel.</p></div><Toggle label="Putar otomatis" checked={library.settings.autoplay} onChange={value => library.setSettings(previous => ({ ...previous, autoplay: value }))} /></div>
        <div className="setting-row"><div><strong>Mulai tanpa suara</strong><p>Aktifkan suara kapan pun Anda siap.</p></div><Toggle label="Mulai tanpa suara" checked={library.settings.muted} onChange={value => library.setSettings(previous => ({ ...previous, muted: value }))} /></div>
        <div className="setting-row"><div><strong>Mode kompatibel otomatis</strong><p>Konversi audio MP2/AC3 ke AAC saat browser memerlukannya.</p></div><Toggle label="Mode kompatibel otomatis" checked={library.settings.compatibility} onChange={value => library.setSettings(previous => ({ ...previous, compatibility: value }))} /></div>
        <div className="setting-row"><div><strong>Tampilkan label kualitas</strong><p>Tampilkan HD, FHD, dan 4K dari nama channel.</p></div><Toggle label="Tampilkan label kualitas" checked={library.settings.showQuality} onChange={value => library.setSettings(previous => ({ ...previous, showQuality: value }))} /></div>
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span><ShieldCheck size={21} /></span><div><h2>Perangkat & privasi</h2><p>Koleksi Anda disimpan di browser ini, bukan akun online.</p></div></div>
        <div className="setting-row"><div><strong>Riwayat menonton</strong><p>{library.history.length} channel tersimpan di riwayat.</p></div><button className="button button-secondary button-small" disabled={!library.history.length} onClick={() => setConfirmation({ title: 'Bersihkan riwayat menonton?', description: 'Riwayat di perangkat ini akan dihapus. Playlist dan favorit tidak akan berubah.', actionLabel: 'Bersihkan riwayat', action: () => { library.setHistory([]); notify('Riwayat menonton dibersihkan.'); } })}>Bersihkan</button></div>
        <div className="setting-row"><div><strong>Daftar favorit</strong><p>{library.favorites.length} channel ditandai sebagai favorit.</p></div><button className="button button-secondary button-small" disabled={!library.favorites.length} onClick={() => setConfirmation({ title: 'Kosongkan daftar favorit?', description: 'Semua penanda favorit akan dihapus. Playlist Anda tetap tersimpan.', actionLabel: 'Kosongkan favorit', action: () => { library.setFavorites([]); notify('Daftar favorit dikosongkan.'); } })}>Kosongkan</button></div>
      </section>
    </div>
    <aside className="about-card"><BrandMark /><h2>TV, dengan cara Anda.</h2><p>Tivora adalah pemutar playlist pribadi untuk menikmati channel yang sudah Anda miliki.</p><div className="about-version"><span>Versi aplikasi</span><strong>2.1.0 · Web</strong></div><div className="about-version"><span>Format playlist</span><strong>M3U / M3U8 / KODIPROP</strong></div><div className="about-version"><span>Pemutar</span><strong>HLS / DASH / MPEG-TS</strong></div><div className="about-note"><ShieldCheck size={18} /><p>Tidak menyediakan siaran, melewati DRM tertutup, atau membuka akses berlangganan.</p></div><button className="text-button" onClick={() => setHelpOpen(true)}>Panduan singkat<ArrowUpRight size={15} /></button></aside>
  </div>;

  const renderPlaylists = () => <>
    <div className="playlist-stats"><div><span className="stat-icon"><ListVideo size={21} /></span><span><small>Playlist aktif</small><strong>{activeSources.length}<em> / {library.sources.length} playlist</em></strong></span></div><div><span className="stat-icon"><Tv size={21} /></span><span><small>Channel tersedia</small><strong>{library.channels.length.toLocaleString('id-ID')}<em> channel unik</em></strong></span></div><div><span className="stat-icon"><RefreshCw size={20} /></span><span><small>Sinkronisasi terakhir</small><strong className="stat-text">{library.sources.length ? timeAgo(Math.max(...library.sources.map(source => source.updatedAt))) : 'Belum ada'}</strong></span></div></div>
    <div className="section-heading playlist-section-heading"><h2>Sumber tontonan Anda <span className="count-label">{library.sources.length}</span></h2><button type="button" className="text-button accent" disabled={Boolean(refreshing)} onClick={async () => { setRefreshing('pack'); try { await handleLoadRecommendedPack(); } finally { setRefreshing(null); } }}><Sparkles size={14} />{refreshing === 'pack' ? 'Memuat paket playlist…' : 'Muat 6 playlist rekomendasi'}</button></div>
    <div className="playlist-list">{library.sources.map(source => <article className={`source-card ${!source.enabled ? 'disabled-source' : ''}`} key={source.id}><div className="source-card-main"><span className="source-icon"><ListVideo size={25} /></span><div className="source-card-info"><div><h3>{source.name}</h3><span className={`source-status ${source.syncing ? '' : source.lastError ? 'warning' : !source.enabled ? 'off' : ''}`}><i />{source.syncing ? 'Menyinkronkan…' : source.lastError ? 'Perlu disinkronkan' : source.enabled ? 'Aktif' : 'Nonaktif'}</span></div><p title={source.type === 'url' ? redactSource(source.url) : source.filename}>{source.type === 'url' ? <Link2 size={12} /> : <Upload size={12} />}{source.type === 'url' ? redactSource(source.url) : source.filename}</p><div className="source-details"><span><Tv size={13} />{source.syncing && !source.channels.length ? 'Memuat daftar channel…' : `${source.channels.length} channel`}</span><span><Clock3 size={13} />{timeAgo(source.updatedAt)}</span><span className="format-tag">{source.type === 'url' ? 'URL PLAYLIST' : 'FILE LOKAL'}</span></div></div><div className="source-card-actions"><Toggle label={`${source.enabled ? 'Nonaktifkan' : 'Aktifkan'} ${source.name}`} checked={source.enabled} onChange={() => library.toggleSource(source.id)} /><button className="icon-button" aria-label={`Hapus playlist ${source.name}`} title="Hapus playlist" onClick={() => removeSource(source)}><Trash2 size={17} /></button></div></div>{source.lastError && !source.syncing && <div className="source-error"><AlertCircle size={15} />{source.lastError}{source.channels.length > 0 ? ' Daftar channel terakhir tetap disimpan.' : ''}</div>}<div className="source-card-footer"><span><ShieldCheck size={14} />{source.type === 'url' ? 'Sumber playlist eksternal' : 'Diimpor dari perangkat Anda'}</span><div>{source.type === 'url' && <button className="text-button" disabled={Boolean(refreshing) || Boolean(source.syncing)} onClick={() => refresh(source)}><RefreshCw size={14} className={refreshing === source.id || source.syncing ? 'spin' : ''} />{refreshing === source.id || source.syncing ? 'Menyinkronkan…' : 'Sinkronkan'}</button>}<button className="text-button accent" onClick={() => openSource(source.id)} disabled={!source.enabled || !source.channels.length}>Lihat channel<ArrowRight size={15} /></button></div></div></article>)}</div>
    <button className="add-source-card" onClick={() => setImportState({})}><span><Plus size={24} /></span><div><strong>Masih ada ruang untuk tontonan baru.</strong><p>Tambahkan playlist lewat URL atau unggah file M3U / M3U8.</p></div><ArrowRight size={20} /></button>
    <div className="playlist-disclaimer"><ShieldCheck size={19} /><p>Tivora hanya memutar sumber yang Anda tambahkan. Gunakan playlist yang Anda miliki izin untuk akses. Playlist HTTP didukung melalui proxy; ketersediaan dan kualitas siaran mengikuti penyedia sumber.</p></div>
  </>;

  return <div className="app-shell">
    {sidebarOpen && <button className="sidebar-backdrop" aria-label="Tutup navigasi" onClick={() => setSidebarOpen(false)} />}
    <aside id="primary-sidebar" className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="Navigasi utama" aria-hidden={isMobile && !sidebarOpen} inert={isMobile && !sidebarOpen}>
      <button className="brand" onClick={() => navigate('home')} aria-label="Tivora beranda"><BrandMark /><span>tivora<span className="brand-period">.</span></span></button>
      <div className="sidebar-section-label">RUANG HIBURAN ANDA</div>
      <nav className="main-nav">{[{ id: 'home', icon: House }, { id: 'channels', icon: LayoutGrid, count: library.channels.length }, { id: 'favorites', icon: Heart, count: favoriteChannels.length }, { id: 'history', icon: History }].map(item => <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => navigate(item.id)} aria-current={page === item.id ? 'page' : undefined}><item.icon size={19} strokeWidth={page === item.id ? 2 : 1.7} /><span>{pageNames[item.id]}</span>{item.count > 0 && <em>{item.count}</em>}</button>)}</nav>
      <div className="sidebar-divider" />
      <div className="sidebar-section-label collection-label"><span>KOLEKSI SAYA</span><button className="tiny-button" onClick={() => { setSidebarOpen(false); setImportState({}); }} aria-label="Tambah playlist ke koleksi"><Plus size={15} /></button></div>
      <button className={`nav-item ${page === 'playlists' ? 'active' : ''}`} onClick={() => navigate('playlists')} aria-current={page === 'playlists' ? 'page' : undefined}><ListVideo size={19} strokeWidth={1.7} /><span>Playlist saya</span>{library.sources.length > 0 && <em>{library.sources.length}</em>}</button>
      <button className="nav-item nav-item-accent" onClick={() => { setSidebarOpen(false); setImportState({}); }}><Plus size={18} strokeWidth={2} /><span>Tambah playlist</span></button>
      <div className="sidebar-playlists">{library.sources.slice(0, 8).map(source => <button key={source.id} onClick={() => openSource(source.id)} title={source.name} className={page === 'channels' && sourceFilter === source.id ? 'selected' : ''}><i className={!source.enabled ? 'off' : source.syncing ? '' : source.lastError ? 'warning' : ''} /><span>{source.name}</span></button>)}</div>
      {categories.length > 2 && <>
        <div className="sidebar-divider" />
        <div className="sidebar-section-label">KATEGORI CHANNEL</div>
        <div className="sidebar-categories">
          {categories.filter(item => item.name !== 'Semua').slice(0, 7).map(item => {
            const Icon = categoryIcons[item.name] || Tv;
            return <button key={item.name} className={page === 'channels' && category === item.name ? 'selected' : ''} onClick={() => openCategory(item.name)}><Icon size={15} /><span>{item.name}</span><em>{item.count}</em></button>;
          })}
        </div>
      </>}
      <button className="sidebar-add" onClick={() => { setSidebarOpen(false); setImportState({}); }}><Plus size={16} />Impor M3U / Stream</button>
      <div className="sidebar-bottom"><div className="sidebar-tip"><span className="tip-icon"><Sparkles size={18} /></span><strong>Satu tempat. Banyak cerita.</strong><p>Playlist favorit Anda,<br />selalu siap menemani.</p><span className="tip-decoration" aria-hidden="true"><Radio size={75} strokeWidth={0.7} /></span></div><button className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => navigate('settings')}><Settings2 size={18} strokeWidth={1.7} /><span>Pengaturan</span></button><button className="nav-item" onClick={() => setHelpOpen(true)}><CircleHelp size={18} strokeWidth={1.7} /><span>Bantuan & pintasan</span><ArrowUpRight size={14} /></button><div className="sidebar-profile"><span className="profile-avatar">P</span><div><strong>Profil pribadi</strong><small>Tersimpan di perangkat ini</small></div><span className="profile-status" title="Penyimpanan lokal" /></div></div>
    </aside>

    <div className="main-shell">
      <header className="topbar"><div className="topbar-location"><button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Buka navigasi" aria-expanded={sidebarOpen} aria-controls="primary-sidebar"><Menu size={21} /></button><span className="desktop-breadcrumb">Jelajahi<ChevronRight size={13} /></span><strong>{pageNames[page]}</strong></div><div className={`global-search ${query ? 'has-query' : ''}`}><Search size={18} /><input ref={searchRef} aria-label="Cari channel" placeholder="Cari channel favorit Anda…" value={query} onChange={event => { setQuery(event.target.value); if (!['channels', 'favorites', 'history'].includes(page)) { setPage('channels'); setCategory('Semua'); setSourceFilter('all'); } }} />{query ? <button className="tiny-button" aria-label="Hapus pencarian" onClick={() => { setQuery(''); searchRef.current.focus(); }}><X size={15} /></button> : <kbd>/</kbd>}</div><div className="topbar-right"><div className="topbar-add-menu" ref={addMenuRef}><button className={`topbar-add-trigger ${addMenuOpen ? 'open' : ''}`} aria-label="Menu tambah playlist" aria-haspopup="menu" aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen(previous => !previous)}><Plus size={15} /><span>Playlist</span><ChevronDown size={13} /></button>{addMenuOpen && <div className="topbar-dropdown" role="menu" aria-label="Pilihan tambah playlist"><button role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'url' }); }}><Link2 size={15} /><div><strong>Dari URL playlist</strong><small>Impor tautan M3U, M3U8, atau PHP</small></div></button><button role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'file' }); }}><FileUp size={15} /><div><strong>Unggah file lokal</strong><small>Pilih file .m3u / .m3u8 dari perangkat</small></div></button><button role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'text' }); }}><ClipboardPaste size={15} /><div><strong>Tempel teks M3U</strong><small>Salin & tempel daftar channel langsung</small></div></button><button role="menuitem" onClick={() => { setAddMenuOpen(false); setImportState({ tab: 'channel' }); }}><Radio size={15} /><div><strong>Tambah stream langsung</strong><small>Masukkan satu URL siaran HLS / TS</small></div></button><div className="dropdown-divider" /><button role="menuitem" onClick={() => { setAddMenuOpen(false); navigate('playlists'); }}><ListVideo size={15} /><div><strong>Kelola semua playlist</strong><small>{library.sources.length} sumber tersimpan</small></div></button></div>}</div><div className="topbar-clock"><Clock3 size={15} /><span>{new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).format(now).replace('.', ':')}<small>WIB</small></span></div><span className="topbar-divider" /><button className="topbar-profile" title="Pengaturan profil lokal" aria-label="Pengaturan profil lokal" onClick={() => navigate('settings')}>P</button></div></header>
      <main className={`main-content page-${page}`}>
        <div className="page-heading"><div><p className="eyebrow">{page === 'home' ? 'SELAMAT DATANG DI TIVORA' : page === 'favorites' ? 'KOLEKSI PERSONAL ANDA' : page === 'history' ? 'LANJUTKAN MOMEN ANDA' : page === 'playlists' ? 'SUMBER HIBURAN ANDA' : page === 'settings' ? 'SESUAI CARA ANDA' : 'DUNIA HIBURAN DALAM GENGGAMAN'}</p><h1>{page === 'home' ? <>Mau nonton apa hari ini<span className="accent-text">?</span></> : page === 'favorites' ? 'Selalu ada tempat untuk favorit.' : page === 'history' ? 'Kembali ke tontonan terakhir.' : page === 'playlists' ? 'Playlist, rapi dalam satu tempat.' : page === 'settings' ? 'Nyaman, sesuai keinginan Anda.' : query ? <>Hasil pencarian<span className="accent-text">.</span></> : <>Semua channel, satu layar<span className="accent-text">.</span></>}</h1><p className="page-subtitle">{page === 'home' ? 'Satu tempat untuk semua channel favorit Anda.' : page === 'favorites' ? 'Channel pilihan Anda, tinggal satu ketukan.' : page === 'history' ? 'Temukan kembali channel yang sudah Anda nikmati.' : page === 'playlists' ? 'Kelola sumber tontonan Anda, tanpa ribet.' : page === 'settings' ? 'Sentuhan kecil untuk pengalaman menonton yang lebih personal.' : query ? `${filtered.length} channel ditemukan untuk “${query}”.` : `Jelajahi ${library.channels.length.toLocaleString('id-ID')} channel dari playlist Anda.`}</p></div>{page !== 'settings' && <button className="button button-primary add-playlist-button" onClick={() => setImportState({})}><Plus size={18} />Tambah playlist</button>}</div>
        {library.storageError && <div className="inline-alert warning storage-alert" role="alert"><AlertCircle size={18} /><span>Penyimpanan browser penuh atau diblokir. Perubahan sesi ini mungkin tidak tersimpan saat halaman ditutup.</span></div>}
        {library.bootstrapError && <div className="inline-alert error bootstrap-alert" role="alert"><AlertCircle size={18} /><div><strong>Playlist contoh belum dapat dimuat.</strong><p>{library.bootstrapError}</p></div><button className="text-button" onClick={library.loadDefault} disabled={library.loading}><RefreshCw size={15} />Coba lagi</button></div>}

        {page === 'home' && <section className="feature-hero"><img className="hero-image" src={assetUrl('images/fjord-hero.jpg')} alt="" /><div className="hero-shade" /><div className="hero-content"><span className="hero-eyebrow"><span />PILIHAN TIVORA</span><h2>Dunia yang luas.<br />Lebih dekat.</h2><p>Cerita luar biasa. Perspektif baru.<br />Jelajahi dunia dari nyaman rumah Anda.</p><div className="hero-buttons"><button className="button button-light" onClick={() => featured ? playChannel(featured) : setImportState({})} disabled={library.loading}>{library.loading ? <LoaderCircle size={16} className="spin" /> : <Play size={16} fill="currentColor" />}{featured || library.loading ? 'Mulai menonton' : 'Tambah playlist'}</button>{featured && <button className={`hero-favorite ${library.favorites.includes(featured.id) ? 'selected' : ''}`} onClick={() => toggleFavorite(featured.id)} aria-label={`${library.favorites.includes(featured.id) ? 'Hapus' : 'Tambahkan'} channel unggulan ${library.favorites.includes(featured.id) ? 'dari' : 'ke'} favorit`} aria-pressed={library.favorites.includes(featured.id)} title="Favoritkan channel"><Heart size={19} fill={library.favorites.includes(featured.id) ? 'currentColor' : 'none'} /></button>}</div><div className="hero-channel"><span className="hero-channel-mark" /><span>{featured ? featured.name.replace(/\s+HD$/i, '') === 'Nat Geo' ? 'National Geographic' : featured.name : 'Temukan tontonan Anda'}</span><i />{featured?.category || 'Playlist pribadi'}{featured?.quality && <em>{featured.quality}</em>}</div></div><div className="hero-corner"><Compass size={17} /><span>Rasa ingin tahu, tanpa batas.</span></div><span className="hero-image-label">LOFOTEN, NORWEGIA</span></section>}

        {['home', 'channels', 'favorites', 'history'].includes(page) && <section className="channels-section">{categoryTabs}{statusToolbar}<div className="section-heading"><div className="section-heading-title"><h2>{page === 'home' ? category === 'Semua' ? 'Channel pilihan' : `Pilihan ${category.toLowerCase()}` : page === 'favorites' ? 'Favorit Anda' : page === 'history' ? 'Baru saja ditonton' : category === 'Semua' ? 'Jelajahi channel' : category}</h2>{page === 'home' ? <span className="section-subtitle">Temukan favorit baru</span> : <span className="count-label">{filtered.length}</span>}</div>{page === 'home' ? <button className="text-button see-all" onClick={() => { setPage('channels'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Lihat semua<ArrowRight size={16} /></button> : <div className="channel-toolbar"><div className="source-select-wrap"><ListVideo size={15} /><select aria-label="Filter playlist" value={sourceFilter} onChange={event => setSourceFilter(event.target.value)}><option value="all">Semua playlist</option>{activeSources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</select></div><div className="sort-select-wrap"><ArrowDownUp size={14} /><select aria-label="Urutkan channel" value={sort} onChange={event => setSort(event.target.value)}><option value="recommended">{page === 'history' ? 'Terbaru' : 'Pilihan'}</option><option value="az">Nama A–Z</option><option value="za">Nama Z–A</option></select></div><div className="view-switch" role="group" aria-label="Tampilan channel"><button className={library.view === 'grid' ? 'active' : ''} onClick={() => library.setView('grid')} aria-label="Tampilan grid" aria-pressed={library.view === 'grid'}><LayoutGrid size={16} /></button><button className={library.view === 'list' ? 'active' : ''} onClick={() => library.setView('list')} aria-label="Tampilan daftar" aria-pressed={library.view === 'list'}><List size={17} /></button></div></div>}</div>{filtered.length || library.loading ? renderCards(page === 'home' ? 12 : visibleCount, page === 'home') : renderEmpty()}{page !== 'home' && filtered.length > visibleCount && <div className="load-more"><p>Menampilkan {visibleCount} dari {filtered.length} channel</p><button className="button button-secondary" onClick={() => setVisibleCount(previous => previous + 48)}>Tampilkan lebih banyak<ChevronDown size={16} /></button></div>}{page === 'history' && historyChannels.length > 0 && <div className="history-clear"><button className="text-button" onClick={() => setConfirmation({ title: 'Bersihkan riwayat menonton?', description: 'Riwayat akan dihapus dari perangkat ini. Channel dan playlist tetap tersimpan.', actionLabel: 'Bersihkan riwayat', action: () => { library.setHistory([]); notify('Riwayat menonton dibersihkan.'); } })}><Trash2 size={14} />Bersihkan riwayat</button></div>}</section>}

        {page === 'home' && <><section className="collection-strip"><span className="collection-strip-icon"><ListVideo size={23} /></span><div><h3>Koleksi Anda, selalu dekat.</h3><p>{library.loading ? 'Sedang menyiapkan playlist Anda…' : `${library.channels.length} channel dari ${activeSources.length} playlist aktif. Siap untuk dijelajahi.`}</p></div><span className="format-pill">M3U / DASH / HLS</span><button className="text-button" onClick={() => navigate('playlists')}>Kelola playlist<ArrowUpRight size={17} /></button></section>{library.channels.length > 0 && <section className="genre-section"><div className="section-heading"><div className="section-heading-title"><h2>Untuk setiap suasana</h2><span className="section-subtitle">Pilih kategori yang pas untuk Anda</span></div></div><div className="genre-grid">{[{ name: 'TV Indonesia', label: 'Siaran nasional & daerah', icon: Tv, tone: 'blue' }, { name: 'Live Event', label: 'Pertandingan & acara langsung', icon: Radio, tone: 'orange' }, { name: 'Sepak Bola', label: 'Liga top & timnas live', icon: Trophy, tone: 'green' }, { name: 'Olahraga Voli', label: 'Proliga & turnamen dunia', icon: Volleyball, tone: 'purple' }, { name: 'Badminton', label: 'BWF Tour & kejuaraan dunia', icon: Flame, tone: 'orange' }, { name: 'Olahraga', label: 'Aksi olahraga terbaik', icon: Trophy, tone: 'green' }, { name: 'Film', label: 'Waktunya movie night', icon: Clapperboard, tone: 'purple' }, { name: 'Berita', label: 'Tetap terhubung dengan dunia', icon: Globe2, tone: 'blue' }, { name: 'Anak-anak', label: 'Cerita untuk si kecil', icon: Smile, tone: 'orange' }].filter(item => library.channels.some(channel => channel.category === item.name)).slice(0, 4).map(item => <button key={item.name} className={`genre-card genre-${item.tone}`} onClick={() => openCategory(item.name)}><item.icon className="genre-icon" size={62} strokeWidth={1} /><span className="genre-label">{item.name}</span><small>{item.label}</small><span className="genre-arrow"><ArrowUpRight size={17} /></span></button>)}</div></section>}</>}
        {page === 'playlists' && renderPlaylists()}
        {page === 'settings' && renderSettings()}
        <footer className="main-footer"><span><strong>tivora.</strong>TV, dengan cara Anda.</span><span><ShieldCheck size={13} />Pemutar pribadi. Konten dari playlist Anda.</span></footer>
      </main>
    </div>

    {importState && <ImportDialog onClose={() => setImportState(null)} onImported={handleImport} onLoadRecommendedPack={handleLoadRecommendedPack} initialSource={importState} />}
    {activeChannel && <Suspense fallback={<div className="player-lazy-loading"><LoaderCircle className="spin" size={30} /><span>Menyiapkan pemutar…</span></div>}><Player channel={activeChannel} channels={recommended} favorites={library.favorites} healthStatuses={health.statuses} onHealthUpdate={health.markChannelStatus} onFavorite={toggleFavorite} onPlay={playChannel} onClose={() => setActiveChannel(null)} settings={library.settings} channelQualities={library.channelQualities} onChannelQuality={library.setChannelQuality} onGlobalQuality={library.applyGlobalQuality} onSettings={library.setSettings} onWatched={library.markWatched} notify={notify} /></Suspense>}
    {helpOpen && <Modal title="Sedikit bantuan, banyak tontonan." description="Kenali Tivora dalam satu menit." onClose={() => setHelpOpen(false)} className="help-modal"><div className="help-steps"><div><span>01</span><section><h3>Bawa playlist Anda</h3><p>Gunakan menu <b>+ Playlist</b> di atas atau samping untuk mengimpor URL M3U/M3U8, mengunggah file, menempel teks M3U, atau menambah URL stream langsung.</p></section></div><div><span>02</span><section><h3>Temukan tontonan yang pas</h3><p>Jelajahi kategori, cari nama channel, lalu ketuk untuk menonton. Ikon hati menyimpan channel ke Favorit.</p></section></div><div><span>03</span><section><h3>Atur ruang hiburan Anda</h3><p>Playlist, favorit, riwayat, dan preferensi disimpan di browser ini. Menghapus data browser akan menghapus koleksi lokal Anda.</p></section></div></div><div className="shortcut-section"><h3><Keyboard size={17} />Jalan pintas, lebih nyaman</h3><div><span>Cari channel</span><kbd>/</kbd><span>atau</span><kbd>Ctrl K</kbd></div><div><span>Tambah playlist baru</span><kbd>N</kbd></div><div><span>Putar / jeda video</span><kbd>Spasi</kbd></div><div><span>Channel sebelumnya / berikutnya</span><kbd>←</kbd><kbd>→</kbd></div><div><span>Layar penuh / suara</span><kbd>F</kbd><kbd>M</kbd></div><div><span>Tutup pemutar atau dialog</span><kbd>Esc</kbd></div></div><div className="inline-alert info"><CircleHelp size={18} /><span>Channel tidak bisa diputar? Sumber mungkin offline, membatasi wilayah, memerlukan izin, atau memakai codec/DRM yang tidak didukung browser. Tivora tidak melewati pembatasan akses.</span></div><div className="modal-actions"><button className="button button-primary" onClick={() => setHelpOpen(false)}>Siap menjelajah<ArrowRight size={16} /></button></div></Modal>}
    {confirmation && <Modal title={confirmation.title} description={confirmation.description} onClose={() => setConfirmation(null)} className="confirm-modal"><div className="modal-actions"><button className="button button-secondary" onClick={() => setConfirmation(null)}>Batal</button><button className="button button-danger" onClick={() => { confirmation.action(); setConfirmation(null); }}><Trash2 size={16} />{confirmation.actionLabel}</button></div></Modal>}
    <div className="toast-stack" aria-live="polite">{toasts.map(toast => <div key={toast.id} className={`toast toast-${toast.type}`} role="status">{toast.type === 'success' ? <CheckCircle2 size={18} /> : toast.type === 'error' ? <AlertCircle size={18} /> : <CircleHelp size={18} />}<span>{toast.message}</span><button className="tiny-button" aria-label="Tutup notifikasi" onClick={() => setToasts(previous => previous.filter(item => item.id !== toast.id))}><X size={15} /></button></div>)}</div>
  </div>;
}
