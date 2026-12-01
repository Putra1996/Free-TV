import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertCircle, ArrowRight, ChevronDown, Download, Heart, ListVideo, LoaderCircle, Maximize, Minimize, Pause, PictureInPicture2, Play, Radio, RefreshCw, Search, SkipBack, SkipForward, SlidersHorizontal, Volume2, VolumeX, X } from 'lucide-react';
import Modal from './Modal.jsx';
import { ChannelHealthBadge } from './ChannelCard.jsx';
import ChannelLogo from './ChannelLogo.jsx';
import QualityPanel from './QualityPanel.jsx';
import { PlaybackEngine, INITIAL_PLAYBACK_STATE } from '../lib/playback-engine.js';
import { effectiveQuality, qualityHeight, qualityLabel } from '../../lib/streaming.mjs';

const PlayerChannels = memo(function PlayerChannels({ channels, selectedId, healthStatuses = {}, onPlay, onWarm }) {
  const [search, setSearch] = useState('');
  const [onlyOnline, setOnlyOnline] = useState(false);
  const [visible, setVisible] = useState(48);
  const filtered = useMemo(() => channels.filter(channel => {
    if (onlyOnline && healthStatuses[channel.id] !== 'online' && channel.id !== selectedId) return false;
    return channel.name.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  }), [channels, search, onlyOnline, healthStatuses, selectedId]);
  useEffect(() => setVisible(48), [search, onlyOnline]);
  return <aside className="player-channel-sidebar"><header><h3>Channel lainnya</h3><div className="player-sidebar-meta"><button type="button" className={`sidebar-online-toggle ${onlyOnline ? 'active' : ''}`} onClick={() => setOnlyOnline(prev => !prev)} aria-pressed={onlyOnline}>Online</button><span>{filtered.length}</span></div></header><div className="player-search"><Search size={16} /><input aria-label="Cari channel di pemutar" placeholder="Cari channel…" value={search} onChange={event => setSearch(event.target.value)} /></div><div className="player-channel-list">{filtered.slice(0, visible).map(channel => { const st = healthStatuses[channel.id]; const isOffline = st === 'offline' && channel.id !== selectedId; return <button key={channel.id} className={`player-channel-item ${channel.id === selectedId ? 'active' : ''} ${isOffline ? 'is-offline-item' : ''}`} aria-disabled={isOffline || undefined} onFocus={() => { if (!isOffline) onWarm?.(channel); }} onClick={() => onPlay(channel)}><div className="mini-channel-logo"><ChannelLogo channel={channel} small /></div><span><strong>{channel.name}</strong><small>{channel.category}</small></span><ChannelHealthBadge status={st} compact />{channel.id === selectedId ? <span className="equalizer"><i /><i /><i /></span> : !isOffline && <Play size={13} />}</button>; })}{filtered.length > visible && <button className="text-button player-more-channels" onClick={() => setVisible(previous => previous + 48)}>Tampilkan {Math.min(48, filtered.length - visible)} lainnya</button>}{!filtered.length && <p className="player-no-results">Channel tidak ditemukan.</p>}</div></aside>;
});

function Diagnostics({ state, onDownload }) {
  const metrics = state.metrics;
  const entries = [
    ['Resolusi aktual', state.height ? `${state.width} × ${state.height}` : 'Belum tersedia'],
    ['Waktu mulai', metrics.startupMs !== null ? `${(metrics.startupMs / 1000).toFixed(2)} dtk` : 'Mengukur…'],
    ['Buffer tersedia', `${metrics.bufferSeconds.toFixed(1)} dtk`],
    ['Estimasi bandwidth', metrics.bandwidth ? `${(metrics.bandwidth / 1000000).toFixed(2)} Mbps` : 'Belum tersedia'],
    ['Buffering setelah mulai', `${metrics.rebufferCount} kali · ${(metrics.rebufferMs / 1000).toFixed(1)} dtk`],
    ['Frame terlewat', `${metrics.droppedFrames} / ${metrics.totalFrames}`],
    ['Estimasi FPS tampil', `${metrics.fps.toFixed(1)} fps`],
    ['Upaya pemulihan', `${metrics.recoveries}`],
    ['Penyesuaian kualitas', `${metrics.adaptiveChanges || 0} kali`],
    ['Sesi siap pakai', metrics.reused ? 'Digunakan kembali' : 'Sesi baru / langsung'],
  ];
  return <section className="stream-diagnostics" data-player-panel aria-label="Statistik streaming"><header><div><Activity size={17} /><h3>Statistik streaming</h3></div><button className="text-button" onClick={onDownload}><Download size={14} />Unduh diagnostik</button></header><div className="diagnostic-grid">{entries.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div><p>Diukur pada pemutar ini. Estimasi bandwidth bukan hasil tes kecepatan internet. Ekspor tidak menyertakan URL, token playlist, atau identitas sesi.</p></section>;
}

function baseChannelKey(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/^\s*\d{1,4}\s*[._:-]\s*/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(hd|fhd|sd|uhd|4k|1080p|720p|480p|360p|alt|backup|cadangan|publik|nasional|indonesia|vidio|vision\+?|indihome|denstv|indovision)\b/gi, '')
    .replace(/\s+\d+\s*$/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

export default function Player({ channel, channels, favorites, healthStatuses = {}, onHealthUpdate, onFavorite, onPlay, onClose, settings, channelQualities = {}, onChannelQuality, onGlobalQuality, onSettings, onWatched, notify }) {
  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const engineRef = useRef(null);
  const qualityButtonRef = useRef(null);
  const closeQuality = useCallback(() => { setQualityOpen(false); requestAnimationFrame(() => qualityButtonRef.current?.focus()); }, []);
  const callbacks = useRef({ onWatched, notify });
  callbacks.current = { onWatched, notify };
  const [playback, setPlayback] = useState(INITIAL_PLAYBACK_STATE);
  const [muted, setMuted] = useState(settings.muted);
  const [volume, setVolume] = useState(0.8);
  const [fullscreen, setFullscreen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const quality = effectiveQuality(settings.quality, channelQualities, channel.id);
  const preferences = useMemo(() => ({ ...settings, quality }), [settings, quality]);
  const aligned = playback.channelId === channel.id;
  const status = aligned ? playback.status : 'loading';
  const favorite = favorites.includes(channel.id);
  const currentIndex = channels.findIndex(item => item.id === channel.id);
  const isBusy = ['loading', 'buffering', 'recovering'].includes(status);
  const currentGroupKey = useMemo(() => baseChannelKey(channel.name), [channel.name]);
  const failedAutoSwitchIds = useRef(new Set());
  useEffect(() => {
    failedAutoSwitchIds.current.clear();
  }, [currentGroupKey]);

  const alternateChannels = useMemo(() => {
    if (!currentGroupKey || currentGroupKey.length < 2) return [];
    const score = candidate => {
      let rank = 0;
      if (healthStatuses[candidate.id] === 'online') rank -= 20;
      else if (healthStatuses[candidate.id] === 'offline') rank += 50;
      if (candidate.headers?.referer || candidate.headers?.origin) rank += 15;
      if (candidate.drm?.type === 'widevine') rank += 30;
      if (/^https:\/\//i.test(candidate.url || '')) rank -= 3;
      return rank;
    };
    return channels
      .filter(item => item.id !== channel.id && baseChannelKey(item.name) === currentGroupKey)
      .sort((a, b) => score(a) - score(b))
      .slice(0, 8);
  }, [channel.id, currentGroupKey, channels, healthStatuses]);
  const nextAlternate = alternateChannels.find(item => !failedAutoSwitchIds.current.has(item.id) && healthStatuses[item.id] !== 'offline')
    || alternateChannels.find(item => !failedAutoSwitchIds.current.has(item.id))
    || alternateChannels[0]
    || null;

  useEffect(() => {
    const video = videoRef.current;
    video.volume = 0.8;
    const engine = new PlaybackEngine(video, { onState: setPlayback, onWatched: id => callbacks.current.onWatched(id) });
    engineRef.current = engine;
    const volumeChange = () => { setVolume(video.volume); setMuted(video.muted); };
    video.addEventListener('volumechange', volumeChange);
    return () => { engine.dispose(); video.removeEventListener('volumechange', volumeChange); engineRef.current = null; };
  }, []);
  useEffect(() => { engineRef.current?.switch(channel, preferences); setQualityOpen(false); }, [channel.id]);
  useEffect(() => {
    if (!aligned) return;
    if (status === 'playing' || status === 'ready') {
      onHealthUpdate?.(channel.id, 'online');
    } else if (status === 'error') {
      onHealthUpdate?.(channel.id, 'offline');
      const autoCandidate = alternateChannels.find(item => !failedAutoSwitchIds.current.has(item.id) && healthStatuses[item.id] !== 'offline')
        || alternateChannels.find(item => !failedAutoSwitchIds.current.has(item.id));
      if (autoCandidate) {
        failedAutoSwitchIds.current.add(channel.id);
        callbacks.current.notify?.(`Sumber utama tidak merespons — beralih otomatis ke cadangan ${autoCandidate.name}…`, 'info');
        onPlay(autoCandidate);
      }
    }
  }, [aligned, status, channel.id, alternateChannels, healthStatuses, onHealthUpdate, onPlay]);
  useEffect(() => {
    if (!channels.length || currentIndex < 0) return;
    const prev = channels[(currentIndex - 1 + channels.length) % channels.length];
    const next = channels[(currentIndex + 1) % channels.length];
    const timer = setTimeout(() => { engineRef.current?.client?.prewarm?.([prev, next]); }, 350);
    return () => clearTimeout(timer);
  }, [channel.id, currentIndex, channels]);
  const warmChannel = useCallback(candidate => {
    if (candidate?.url) engineRef.current?.client?.prewarm?.([candidate]);
  }, []);
  useEffect(() => { engineRef.current?.setPreferences(preferences); }, [preferences]);
  useEffect(() => {
    const change = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  const stepChannel = useCallback(direction => {
    if (channels.length) onPlay(channels[(Math.max(currentIndex, 0) + direction + channels.length) % channels.length]);
  }, [channels, currentIndex, onPlay]);
  const togglePlay = useCallback(() => {
    if (['loading', 'error'].includes(status)) return;
    const video = videoRef.current;
    if (video.paused) video.play().catch(() => notify('Ketuk putar untuk memulai video.', 'info'));
    else video.pause();
  }, [status, notify]);
  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    video.muted = !video.muted;
    if (!video.muted && !video.volume) video.volume = 0.8;
    engineRef.current?.clearSoundNotice();
  }, []);
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (stageRef.current?.requestFullscreen) await stageRef.current.requestFullscreen();
      else if (videoRef.current?.webkitEnterFullscreen) videoRef.current.webkitEnterFullscreen();
      else notify('Layar penuh tidak tersedia di browser ini.', 'info');
    } catch { notify('Layar penuh tidak diizinkan di jendela ini.', 'info'); }
  }, [notify]);
  useEffect(() => {
    const handler = event => {
      if (event.target.matches('input, select, textarea') || event.target.isContentEditable || event.target.closest('[data-player-panel]')) return;
      if (event.code === 'Space' && !event.target.closest('button')) { event.preventDefault(); togglePlay(); }
      if (event.key.toLowerCase() === 'm') { event.preventDefault(); toggleMute(); }
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); toggleFullscreen(); }
      if (event.key === 'ArrowRight') { event.preventDefault(); stepChannel(1); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); stepChannel(-1); }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [stepChannel, togglePlay, toggleMute, toggleFullscreen]);

  const pictureInPicture = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled && videoRef.current.readyState > 0) await videoRef.current.requestPictureInPicture();
      else notify('Picture-in-picture tersedia setelah video dimulai, pada browser yang mendukung.', 'info');
    } catch { notify('Picture-in-picture tidak tersedia untuk video ini.', 'info'); }
  };
  const downloadDiagnostics = () => {
    const data = engineRef.current?.diagnostics();
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'tivora-diagnostik.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const qualityPanel = floating => <QualityPanel key={channel.id} channel={channel} settings={settings} channelQuality={channelQualities[channel.id]} overrideCount={Object.keys(channelQualities).length} playback={playback} onChannelQuality={onChannelQuality} onGlobalQuality={onGlobalQuality} onSettings={onSettings} onClose={closeQuality} notify={notify} floating={floating} />;
  const loadingLabel = status === 'recovering' ? 'Menyambungkan kembali…' : status === 'buffering' ? 'Menjaga siaran tetap berjalan…' : playback.mode === 'full' ? 'Menyiapkan video kompatibel…' : playback.mode === 'audio' ? 'Menyesuaikan audio…' : 'Menyiapkan tontonan Anda…';

  return <Modal title={`Pemutar ${channel.name}`} onClose={onClose} hideHeader className="player-modal">
    <div className="player-header"><div><span className="player-eyebrow"><Radio size={14} />PEMUTAR TIVORA</span><span className="player-header-name">{channel.name}</span></div><button className="icon-button" onClick={onClose} aria-label="Tutup pemutar"><X size={21} /></button></div>
    <div className="player-layout"><div className="player-main">
      <div className={`video-stage ${status === 'error' ? 'has-error' : ''}`} ref={stageRef} tabIndex={0} aria-label="Area video. Spasi untuk putar atau jeda.">
        <video ref={videoRef} playsInline referrerPolicy="no-referrer" onClick={togglePlay} />
        {status === 'playing' && <div className="video-live-label"><span className="live-dot" />{playback.isLive ? 'LANGSUNG' : 'VIDEO'}{playback.height > 0 && <span>{playback.height}p</span>}</div>}
        {isBusy && <div className="video-state"><span className="video-loading-icon"><LoaderCircle className="spin" size={32} /></span><strong>{loadingLabel}</strong><p>{channel.name}{playback.metrics.cachedCodec ? ' · profil codec tersimpan' : ''}</p>{status === 'recovering' && playback.notice && <small className="recovery-message">{playback.notice}</small>}</div>}
        {status === 'ready' && playback.paused && <button className="big-play-button" onClick={togglePlay} aria-label="Mulai putar"><Play size={34} fill="currentColor" /></button>}
        {status === 'error' && <div className="video-state error-state"><span className="video-error-icon"><AlertCircle size={28} /></span><h3>Channel belum dapat diputar</h3><p>{playback.error}</p><div><button className="button button-primary" onClick={() => engineRef.current?.retry()}><RefreshCw size={16} />Coba lagi</button>{nextAlternate && <button className="button button-secondary" onClick={() => onPlay(nextAlternate)}><Play size={14} fill="currentColor" />Sumber cadangan</button>}<button className="button button-secondary" onClick={() => stepChannel(1)}>Channel lain<ArrowRight size={16} /></button></div></div>}
        {playback.silentAutoplay && status === 'playing' && <button className="sound-notice" onClick={toggleMute}><VolumeX size={15} />Ketuk untuk mengaktifkan suara</button>}
        <div className="video-controls"><button className="player-control" onClick={togglePlay} aria-label={playback.paused ? 'Putar video' : 'Jeda video'} disabled={status === 'loading' || status === 'error'}>{playback.paused ? <Play size={20} fill="currentColor" /> : <Pause size={20} fill="currentColor" />}</button><button className="player-control secondary-control" onClick={() => stepChannel(-1)} aria-label="Channel sebelumnya"><SkipBack size={18} /></button><button className="player-control" onClick={() => stepChannel(1)} aria-label="Channel berikutnya"><SkipForward size={18} /></button><span className="control-divider" /><button className="player-control" onClick={toggleMute} aria-label={muted ? 'Aktifkan suara' : 'Matikan suara'}>{muted || !volume ? <VolumeX size={19} /> : <Volume2 size={19} />}</button><input className="volume-slider" aria-label="Volume" type="range" min="0" max="1" step="0.05" value={muted ? 0 : volume} onChange={event => { const value = Number(event.target.value); videoRef.current.volume = value; videoRef.current.muted = value === 0; }} /><button className={`live-control ${status === 'playing' ? 'is-playing' : ''}`} disabled={!playback.isLive || !playback.height} onClick={() => engineRef.current?.goLive()} title="Kembali ke siaran langsung"><span />{playback.isLive ? 'LIVE' : 'VIDEO'}</button><div className="control-spacer" /><button className={`player-quality-button ${qualityOpen ? 'active' : ''}`} ref={qualityButtonRef} aria-label="Kualitas streaming" aria-expanded={qualityOpen} onClick={() => setQualityOpen(previous => !previous)}><SlidersHorizontal size={16} /><span>{playback.height && aligned ? `${playback.height}p` : 'Kualitas'}</span><ChevronDown size={12} /></button><button className={`player-control ${statsOpen ? 'active' : ''}`} aria-label="Statistik streaming" aria-expanded={statsOpen} onClick={() => { if (fullscreen) toggleFullscreen(); setStatsOpen(previous => !previous); }} title="Statistik streaming"><Activity size={18} /></button><button className="player-control secondary-control" onClick={pictureInPicture} aria-label="Picture-in-picture"><PictureInPicture2 size={19} /></button><button className="player-control" onClick={toggleFullscreen} aria-label={fullscreen ? 'Keluar layar penuh' : 'Layar penuh'}>{fullscreen ? <Minimize size={19} /> : <Maximize size={19} />}</button></div>
        {qualityOpen && fullscreen && qualityPanel(true)}
      </div>
      <div className="playing-info"><div className="playing-logo"><ChannelLogo key={channel.id} channel={channel} small /></div><div><div className="playing-title"><h2>{channel.name}</h2>{channel.quality && <span className="quality-badge" title="Label dari nama channel">{channel.quality}</span>}<ChannelHealthBadge status={status === 'playing' || status === 'ready' ? 'online' : status === 'error' ? 'offline' : healthStatuses[channel.id]} compact /></div><p>{channel.category}<span>•</span>{channel.sourceName}</p>{alternateChannels.length > 0 && <div className="alternate-sources-row"><span>Sumber alternatif:</span>{alternateChannels.map((alt, idx) => <button key={alt.id} type="button" className="alternate-source-pill" onClick={() => onPlay(alt)}>{`Cadangan ${idx + 1} · ${(alt.streamKind || 'hls').toUpperCase()}${alt.sourceName && alt.sourceName !== channel.sourceName ? ` (${alt.sourceName})` : ''}`}</button>)}</div>}</div><button className={`button favorite-player ${favorite ? 'active' : ''}`} onClick={() => onFavorite(channel.id)} aria-pressed={favorite}><Heart size={17} fill={favorite ? 'currentColor' : 'none'} /><span>{favorite ? 'Difavoritkan' : 'Favorit'}</span></button></div>
      <div className="playback-quality-summary"><span><i />{playback.height && aligned ? `Aktual ${playback.height}p` : 'Mendeteksi resolusi'}</span><span>Preferensi {qualityLabel(quality)} <em>· {Object.hasOwn(channelQualities, channel.id) ? 'channel ini' : 'global'}</em></span><button onClick={() => setQualityOpen(previous => !previous)}>Atur<SlidersHorizontal size={12} /></button></div>
      {qualityOpen && !fullscreen && qualityPanel(false)}
      {statsOpen && <Diagnostics state={playback} onDownload={downloadDiagnostics} />}
      <div className="program-note"><ListVideo size={18} /><div><strong>{playback.mode ? `Mode kompatibel${playback.metrics.reused ? ' · sesi digunakan kembali' : ''}.` : 'Tontonan Anda, tanpa distraksi.'}</strong><p>{playback.mode === 'audio' ? 'Audio dikonversi ke AAC. Video asli tetap dipertahankan.' : playback.mode === 'full' ? `Video H.264 dan audio AAC. Batas hasil konversi ${playback.conversion?.maxHeight || '…'}p; sumber yang lebih rendah tidak diperbesar.` : 'Kualitas mengikuti varian sumber. Pergantian kualitas langsung tidak mengosongkan buffer.'}{qualityHeight(quality) > (playback.conversion?.serverLimit || Infinity) && playback.mode === 'full' ? ' Preferensi lebih tinggi dibatasi kapasitas konversi server ini.' : ''}</p>{playback.notice && !isBusy && <p className="playback-notice">{playback.notice}</p>}{playback.conversion?.adaptiveLimited && <button className="text-button accent adaptive-retry" onClick={() => engineRef.current?.retry()}>Coba kualitas pilihan lagi<RefreshCw size={12} /></button>}</div></div>
      <div className="player-bottom"><span><kbd>←</kbd><kbd>→</kbd> Ganti channel</span><span><kbd>F</kbd> Layar penuh</span><span><kbd>M</kbd> Suara</span><span><kbd>Esc</kbd> Tutup</span></div>
    </div><PlayerChannels channels={channels} selectedId={channel.id} healthStatuses={healthStatuses} onPlay={onPlay} onWarm={warmChannel} /></div>
  </Modal>;
}
