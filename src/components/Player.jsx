import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertCircle, ArrowRight, Cast, ChevronDown, Clock3, Download, Headphones, Heart, ListVideo, LoaderCircle, Maximize, Minimize, PictureInPicture2, Play, Radio, Ratio, RefreshCw, Search, Server, SkipBack, SkipForward, SlidersHorizontal, Square, Volume2, VolumeX, X } from 'lucide-react';
import Modal from './Modal.jsx';
import { ChannelHealthBadge } from './ChannelCard.jsx';
import ChannelLogo from './ChannelLogo.jsx';
import QualityPanel from './QualityPanel.jsx';
import { PlaybackEngine, INITIAL_PLAYBACK_STATE } from '../lib/playback-engine.js';
import { createIdleHider } from '../lib/idle-hide.js';
import { remoteKey } from '../lib/tv-navigation.js';
import { getCastRelayCandidates, getSameOriginEdgeRelayUrl, hasCapableStreamRelay, isEncryptedOxygenStream } from '../lib/https-relay.js';
import { buildCastMedia, planCastAttempts, rankCastCandidates } from '../lib/cast-media.js';
import { effectiveQuality, qualityHeight, qualityLabel } from '../../lib/streaming.mjs';
import { canFailoverBetweenChannels, canonicalChannelBaseKey, channelRegion, extractLiveEventMeta, isCommunityEventSource, isLiveEventChannel } from '../../lib/playlist.mjs';

const EXPANDED_PLAYER_KEY = 'tivora.player-expanded.v2';
const PANEL_AUTO_HIDE_MS = 5000;
const CONTROLS_AUTO_HIDE_MS = 4000;
const CHANNELS_AUTO_HIDE_MS = 6000;

// The player opens edge-to-edge by default; the header button still shrinks it
// back to the compact card, and the choice is remembered per device.
function readExpandedPlayer() {
  try {
    const stored = globalThis.localStorage?.getItem(EXPANDED_PLAYER_KEY);
    if (stored === '1' || stored === '0') return stored === '1';
  } catch {}
  return true;
}
function writeExpandedPlayer(value) {
  try { globalThis.localStorage?.setItem(EXPANDED_PLAYER_KEY, value ? '1' : '0'); } catch {}
}
function readCompactViewport() {
  try { return Boolean(globalThis.matchMedia?.('(max-width: 640px)')?.matches); } catch { return false; }
}

const ASPECT_MODES = [
  { id: 'fit', label: 'Otomatis' },
  { id: 'fill', label: 'Penuh' },
  { id: '16-9', label: '16:9' },
  { id: '4-3', label: '4:3' },
];

const SLEEP_PRESETS = [0, 15, 30, 60, 90];

const PlayerChannels = memo(function PlayerChannels({ channels, selectedId, healthStatuses = {}, onPlay, onWarm, onInteract, onHoldChange, overlay = false, onClose }) {
  const [search, setSearch] = useState('');
  const [onlyOnline, setOnlyOnline] = useState(false);
  const [visible, setVisible] = useState(48);
  const filtered = useMemo(() => channels.filter(channel => {
    if (onlyOnline && healthStatuses[channel.id] !== 'online' && channel.id !== selectedId) return false;
    const q = search.trim().toLocaleLowerCase();
    if (!q) return true;
    return `${channel.number || ''} ${channel.name} ${channel.category}`.toLocaleLowerCase().includes(q);
  }), [channels, search, onlyOnline, healthStatuses, selectedId]);
  useEffect(() => setVisible(48), [search, onlyOnline]);
  return (
    <aside
      className={`player-channel-sidebar ${overlay ? 'is-overlay' : ''}`}
      onPointerMove={onInteract}
      onPointerDown={onInteract}
      onScrollCapture={onInteract}
      onFocusCapture={() => onHoldChange?.(true)}
      onBlurCapture={() => onHoldChange?.(false)}
    >
      <header>
        <h3>Daftar Saluran</h3>
        <div className="player-sidebar-meta">
          <button type="button" className={`sidebar-online-toggle ${onlyOnline ? 'active' : ''}`} onClick={() => setOnlyOnline(prev => !prev)} aria-pressed={onlyOnline}>Online</button>
          <span>{filtered.length}</span>
        </div>
        {overlay && onClose && (
          <button type="button" className="icon-button sidebar-close" onClick={onClose} aria-label="Tutup daftar saluran" title="Tutup daftar saluran"><X size={15} /></button>
        )}
      </header>
      <div className="player-search">
        <Search size={16} />
        <input aria-label="Cari channel di pemutar" placeholder="Cari nama atau nomor…" value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      <div className="player-channel-list">
        {filtered.slice(0, visible).map(channel => {
          const st = healthStatuses[channel.id];
          const isOffline = st === 'offline' && channel.id !== selectedId;
          return (
            <button
              key={channel.id}
              className={`player-channel-item ${channel.id === selectedId ? 'active' : ''} ${isOffline ? 'is-offline-item' : ''}`}
              aria-disabled={isOffline || undefined}
              onFocus={() => { if (!isOffline) onWarm?.(channel); }}
              onClick={() => onPlay(channel)}
            >
              <div className="mini-channel-logo"><ChannelLogo channel={channel} small /></div>
              <span>
                <strong><em className="mini-ch-num">{String(channel.number || 1).padStart(3, '0')}</em> {channel.name}</strong>
                <small>{channel.category}</small>
              </span>
              <ChannelHealthBadge status={st} compact />
              {channel.id === selectedId ? <span className="equalizer"><i /><i /><i /></span> : !isOffline && <Play size={13} />}
            </button>
          );
        })}
        {filtered.length > visible && (
          <button className="text-button player-more-channels" onClick={() => setVisible(previous => previous + 48)}>
            Tampilkan {Math.min(48, filtered.length - visible)} lainnya
          </button>
        )}
        {!filtered.length && <p className="player-no-results">Channel tidak ditemukan.</p>}
      </div>
    </aside>
  );
});

function Diagnostics({ state, cast = null, onDownload, onClose, floating = false, autoHideSeconds = 0 }) {
  const metrics = state.metrics;
  const entries = [
    ['Resolusi aktual', state.height ? `${state.width} × ${state.height}` : 'Belum tersedia'],
    ['Waktu mulai', metrics.startupMs !== null ? `${(metrics.startupMs / 1000).toFixed(2)} dtk` : 'Mengukur…'],
    ['Buffer tersedia', `${metrics.bufferSeconds.toFixed(1)} dtk`],
    ['Jarak ke siaran langsung', Number.isFinite(metrics.liveLatency) ? `${metrics.liveLatency.toFixed(1)} dtk` : 'Belum tersedia'],
    ['Estimasi bandwidth', metrics.bandwidth ? `${(metrics.bandwidth / 1000000).toFixed(2)} Mbps` : 'Belum tersedia'],
    ['Buffering setelah mulai', `${metrics.rebufferCount} kali · ${(metrics.rebufferMs / 1000).toFixed(1)} dtk`],
    ['Frame terlewat', `${metrics.droppedFrames} / ${metrics.totalFrames}`],
    ['Estimasi FPS tampil', `${metrics.fps.toFixed(1)} fps`],
    ['Upaya pemulihan', `${metrics.recoveries}`],
    ['Penyesuaian kualitas', `${metrics.adaptiveChanges || 0} kali`],
    ['Sesi siap pakai', metrics.reused ? 'Digunakan kembali' : 'Sesi baru / langsung'],
    ...(state.fullscreenMode ? [['Layar penuh', state.fullscreenMode]] : []),
  ];
  return (
    <section className={`stream-diagnostics ${floating ? 'floating' : ''}`} data-player-panel aria-label="Statistik streaming">
      <header>
        <div><Activity size={17} /><h3>Statistik streaming</h3></div>
        <div className="diagnostics-actions">
          <button className="text-button" onClick={onDownload}><Download size={14} />Unduh diagnostik</button>
          {onClose && <button className="icon-button" aria-label="Tutup statistik streaming" onClick={onClose}><X size={15} /></button>}
        </div>
      </header>
      <div className="diagnostic-grid">
        {entries.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
      </div>
      {cast?.phase && (
        <div className="diagnostic-cast">
          <span>Chromecast</span>
          <strong>
            {cast.phase === 'playing' ? 'Diputar di TV'
              : cast.phase === 'loading' ? `Mengirim ke TV (${cast.attempt}/${cast.total})`
                : cast.phase === 'timeout' ? 'TV tidak mulai memutar'
                  : cast.phase === 'connect' ? 'Menyiapkan percobaan'
                    : 'Gagal di TV'}
            {cast.reason ? ` · ${cast.reason}` : ''}
            {cast.viaRelay === true ? ' · lewat relay' : cast.viaRelay === false ? ' · langsung' : ''}
          </strong>
          {cast.url && (
            <div className="diagnostic-cast-url">
              <code title={cast.url}>{cast.url}</code>
              <button type="button" className="text-button" onClick={() => { try { navigator.clipboard?.writeText(cast.url); } catch {} }}>Salin URL</button>
            </div>
          )}
        </div>
      )}
      <p>Diukur pada pemutar ini. Estimasi bandwidth bukan hasil tes kecepatan internet. Ekspor tidak menyertakan URL, token playlist, atau identitas sesi.</p>
      {floating && <small className="panel-auto-hint">Panel menutup otomatis{autoHideSeconds > 0 ? ` dalam ${autoHideSeconds} detik` : ''} · klik di layar untuk menutup.</small>}
    </section>
  );
}

function baseChannelKey(name = '') {
  return canonicalChannelBaseKey(name);
}

function serverVariantBadge(srv, idx) {
  const parenMatch = /\(([^()]{1,28})\)\s*$/.exec(String(srv?.name || '').trim());
  if (parenMatch?.[1]) {
    const tag = parenMatch[1].trim();
    if (!/^server\s*\d+$/i.test(tag) && !/^\d{3,4}p$/i.test(tag)) {
      return `Server ${idx + 1} · ${tag}`;
    }
  }
  const url = String(srv?.url || '');
  const oxyMatch = /cdn(\d+)-reg(\d+)\.mm\.oxygen\.id/i.exec(url);
  if (oxyMatch) return `Server ${idx + 1} · Oxygen Reg${oxyMatch[2]}`;
  if (/astatv\.karaa\.web\.id/i.test(url)) return `Server ${idx + 1} · AstaTV`;
  if (/dens\.tv/i.test(url)) return `Server ${idx + 1} · DensTV`;
  if (/rctiplus\.id/i.test(url)) return `Server ${idx + 1} · R+`;
  if (/cnnindonesia\.com|cnbcindonesia\.com|detik\.com/i.test(url)) return `Server ${idx + 1} · TransMedia`;
  if (/tvri\.go\.id/i.test(url)) return `Server ${idx + 1} · TVRI OTT`;
  const repoShort = srv?.sourceName ? srv.sourceName.replace(/^Koleksi\s+/i, '').split('·')[0].trim() : '';
  return `Server ${idx + 1}${repoShort ? ` · ${repoShort}` : ''}`;
}

export default function Player({ channel, communityListingStale = false, channels, favorites, healthStatuses = {}, onHealthUpdate, onProbeAlternates, onFavorite, onPlay, onClose, settings, channelQualities = {}, onChannelQuality, onGlobalQuality, onSettings, onWatched, notify }) {
  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const engineRef = useRef(null);
  const qualityButtonRef = useRef(null);
  const zapTimerRef = useRef(null);
  const closeQuality = useCallback(() => { setQualityOpen(false); requestAnimationFrame(() => qualityButtonRef.current?.focus()); }, []);
  const callbacks = useRef({ onWatched, notify, onClose });
  callbacks.current = { onWatched, notify, onClose };

  const [playback, setPlayback] = useState(INITIAL_PLAYBACK_STATE);
  const [muted, setMuted] = useState(settings.muted);
  const [volume, setVolume] = useState(0.8);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [viewportFullscreen, setViewportFullscreen] = useState(false);
  const fullscreen = nativeFullscreen || viewportFullscreen;
  const [qualityOpen, setQualityOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [expanded, setExpanded] = useState(readExpandedPlayer);
  const [compactViewport, setCompactViewport] = useState(readCompactViewport);
  const [aspectIndex, setAspectIndex] = useState(0);
  const [audioOnly, setAudioOnly] = useState(false);
  const [previousVideoError, setPreviousVideoError] = useState('');
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepRemainingMin, setSleepRemainingMin] = useState(0);
  const [zapDigits, setZapDigits] = useState('');
  const [panelActivity, setPanelActivity] = useState(0);
  const [panelCountdown, setPanelCountdown] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsTimerRef = useRef(null);
  const lastActivityRef = useRef(0);
  const [channelsVisible, setChannelsVisible] = useState(true);
  const channelsHiderRef = useRef(null);
  const panelGuardUntilRef = useRef(0);

  // Google Cast / Chromecast state
  const [castAvailable, setCastAvailable] = useState(false);
  const [castInitializing, setCastInitializing] = useState(false);
  const [castSession, setCastSession] = useState(null);
  const [castDevice, setCastDevice] = useState(null);
  const castContextRef = useRef(null);
  const castSdkLoadedRef = useRef(false);
  const castLoaderRef = useRef(null);
  const castLoadedChannelRef = useRef(null);
  const layoutRef = useRef(null);
  const fullscreenRef = useRef(false);
  const channelsVisibleRef = useRef(true);
  const castWatchdogRef = useRef(null);
  const castReportRef = useRef(null);
  const [castReport, setCastReport] = useState(null);

  const RECEIVER_APP_ID = 'CC1AD845'; // Default media receiver app ID

  const aspectMode = ASPECT_MODES[aspectIndex] || ASPECT_MODES[0];
  const quality = effectiveQuality(settings.quality, channelQualities, channel.id);
  const preferences = useMemo(() => ({ ...settings, quality }), [settings, quality]);
  const aligned = playback.channelId === channel.id;
  const status = aligned ? playback.status : 'loading';
  const favorite = favorites.includes(channel.id);
  const currentIndex = channels.findIndex(item => item.id === channel.id);
  const isBusy = ['loading', 'buffering', 'recovering'].includes(status);
  const currentGroupKey = useMemo(() => `${baseChannelKey(channel.name)}:${channelRegion(channel)}`, [channel.name, channel.url]);
  const failedAutoSwitchIds = useRef(new Set());
  const lockedGroupOrderRef = useRef({ key: '', ids: [] });
  const unprobedCheckedIdsRef = useRef(new Set());

  useEffect(() => {
    failedAutoSwitchIds.current.clear();
    setPreviousVideoError('');
  }, [currentGroupKey]);

  // Sleep Timer countdown: auto-closes player and frees MSE buffers when timer expires
  useEffect(() => {
    if (!sleepMinutes) {
      setSleepRemainingMin(0);
      return undefined;
    }
    const endAt = Date.now() + sleepMinutes * 60 * 1000;
    setSleepRemainingMin(sleepMinutes);
    const interval = setInterval(() => {
      const leftMs = endAt - Date.now();
      if (leftMs <= 0) {
        clearInterval(interval);
        callbacks.current.notify?.('Timer tidur selesai — pemutar ditutup otomatis untuk menghemat daya.', 'info');
        callbacks.current.onClose?.();
      } else {
        setSleepRemainingMin(Math.max(1, Math.ceil(leftMs / 60000)));
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [sleepMinutes]);

  const cycleSleepTimer = useCallback(() => {
    setSleepMinutes(prev => {
      const idx = SLEEP_PRESETS.indexOf(prev);
      const next = SLEEP_PRESETS[(idx + 1) % SLEEP_PRESETS.length];
      notify(next ? `Timer tidur diatur ${next} menit.` : 'Timer tidur dinonaktifkan.', 'info');
      return next;
    });
  }, [notify]);

  // Google Cast / Chromecast initialization
  useEffect(() => {
    if (castSdkLoadedRef.current) {
      // SDK already loaded, just (re)init Cast context for this channel
      initCast();
      return;
    }
    if (typeof window === 'undefined') return;

    // Cast SDK already globally available?
    if (window.cast && window.cast.framework) {
      castSdkLoadedRef.current = true;
      initCast();
      return;
    }

    // Dynamically load Cast Sender SDK
    setCastInitializing(true);
    const script = document.createElement('script');
    script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    script.onload = () => {
      castSdkLoadedRef.current = true;
      setCastInitializing(false);
      initCast();
    };
    script.onerror = () => {
      setCastInitializing(false);
      console.warn('Cast SDK failed to load');
    };
    document.head.appendChild(script);
  }, [channel]);

  const initCast = useCallback(() => {
    if (!window.cast || !window.cast.framework) {
      setCastAvailable(false);
      return;
    }

    try {
      const context = cast.framework.CastContext.getInstance();
      castContextRef.current = context;

      const options = new cast.framework.CastOptions();
      options.receiverApplicationId = RECEIVER_APP_ID;
      options.autoJoinPolicy = chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED;

      context.setOptions(options);

      context.addEventListener(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, event => {
        if (event.sessionState === cast.framework.SessionState.SESSION_STARTED) {
          const session = context.getCurrentSession();
          setCastSession(session);
          setCastDevice(session?.device || null);
          setCastAvailable(true);
          notify('Disambungkan ke Chromecast — TV dapat memutar meskipun HP dimatikan.', 'info');
          if (channel?.url) {
            castLoaderRef.current?.(session, channel);
          }
        } else if (event.sessionState === cast.framework.SessionState.SESSION_ENDED) {
          setCastSession(null);
          setCastDevice(null);
          setCastAvailable(false);
          notify('Putaran Chromecast diakhiri.', 'info');
        } else if (event.sessionState === cast.framework.SessionState.SESSION_FAILED) {
          setCastSession(null);
          setCastDevice(null);
          setCastAvailable(false);
          notify('Gagal terhubung ke Chromecast.', 'error');
        }
      });

      setCastAvailable(true);
    } catch (error) {
      console.warn('Cast initialization failed:', error);
      setCastAvailable(false);
    }
  }, [channel, notify]);

  const reportCast = useCallback(patch => {
    const next = { ...(castReportRef.current || {}), ...patch, at: new Date().toISOString() };
    castReportRef.current = next;
    setCastReport(next);
  }, []);

  const clearCastWatchdog = useCallback(() => {
    if (castWatchdogRef.current) {
      clearTimeout(castWatchdogRef.current);
      castWatchdogRef.current = null;
    }
  }, []);

  useEffect(() => () => { clearTimeout(castWatchdogRef.current); }, []);

  // Kirim satu percobaan (kanal + relay) ke TV. URL selalu absolut & https
  // karena perangkat Cast mengambilnya sendiri tanpa header dari aplikasi.
  const loadCastCandidate = useCallback((session, attempt, attempts, index) => {
    if (!session || !attempt?.channel) return Promise.resolve(false);
    if (typeof chrome === 'undefined' || !chrome.cast?.media) return Promise.resolve(false);
    const candidate = attempt.channel;
    const media = buildCastMedia(candidate, {
      headers: candidate.headers,
      relays: attempt.relays,
      sameOriginRelay: attempt.sameOriginRelay,
      forceDirect: Boolean(attempt.direct),
    });
    if (!media.ok) {
      notify(media.reason, 'error');
      reportCast({ phase: 'error', reason: media.reason, channel: candidate.name });
      return Promise.resolve(false);
    }
    reportCast({
      phase: 'loading',
      channel: candidate.name,
      url: media.url,
      viaRelay: media.viaRelay,
      attempt: index + 1,
      total: attempts.length,
      reason: '',
    });
    const tryNext = reason => {
      clearCastWatchdog();
      const nextIndex = index + 1;
      if (nextIndex < attempts.length) {
        const next = attempts[nextIndex];
        notify(`${reason} Mencoba ${next.channel.name}${next.relays.length ? ' lewat relay lain' : ''}…`, 'info');
        return loadCastCandidate(session, next, attempts, nextIndex);
      }
      notify(`${reason} Tidak ada server lain yang bisa dipakai Chromecast.`, 'error');
      return Promise.resolve(false);
    };
    try {
      const mediaInfo = new chrome.cast.media.MediaInfo(media.url, media.contentType);
      mediaInfo.streamType = chrome.cast.media.StreamType.LIVE;
      mediaInfo.metadata = new chrome.cast.media.GenericMediaMetadata();
      mediaInfo.metadata.title = media.title;
      mediaInfo.metadata.subtitle = media.subtitle;
      if (media.image) mediaInfo.metadata.images = [{ url: media.image }];
      mediaInfo.customData = { channelName: candidate.name, channelId: candidate.id, viaRelay: media.viaRelay };

      const request = new chrome.cast.media.LoadRequest(mediaInfo);
      return session.load(request).then(castMedia => {
        castLoadedChannelRef.current = candidate.id;
        clearCastWatchdog();
        // Pantau kegagalan pemutaran di TV (bukan hanya kegagalan load) agar
        // layar hitam dialihkan ke server/relay lain alih-alih diam saja.
        if (castMedia?.addUpdateListener) {
          const onUpdate = updated => {
            if (!updated) return;
            const playing = updated.playerState === chrome.cast.media.PlayerState.PLAYING
              || Number(updated.currentTime || 0) > 0.4;
            if (playing) {
              clearCastWatchdog();
              if (castReportRef.current?.phase !== 'playing') {
                reportCast({ phase: 'playing', reason: '', channel: candidate.name });
              }
            }
            const failed = updated.playerState === chrome.cast.media.PlayerState.IDLE
              && updated.idleReason === chrome.cast.media.IdleReason.ERROR;
            if (!failed) return;
            try { updated.removeUpdateListener?.(onUpdate); } catch {}
            reportCast({ phase: 'error', reason: `idle:${updated.idleReason || 'ERROR'}`, channel: candidate.name });
            tryNext(`TV gagal memutar ${candidate.name}.`);
          };
          castMedia.addUpdateListener(onUpdate);
        }
        // Gejala "hanya logo": receiver menerima media tetapi tidak pernah
        // mulai memutar dan tidak melaporkan error. Setelah 12 detik, coba
        // percobaan berikutnya (relay lain / server lain / URL langsung).
        clearCastWatchdog();
        castWatchdogRef.current = setTimeout(() => {
          if (castReportRef.current?.phase === 'playing') return;
          reportCast({ phase: 'timeout', reason: 'TV tidak mulai memutar dalam 12 detik', channel: candidate.name });
          tryNext('TV tidak mulai memutar (layar hanya logo).');
        }, 12000);
        notify(media.viaRelay
          ? `Siaran ${candidate.name} dikirim ke TV lewat relay agar header sumber ikut terkirim.`
          : `Siaran ${candidate.name} diputar langsung di TV.`, 'info');
        return true;
      }).catch(error => {
        console.warn('Cast load failed:', error);
        const detail = [error?.code, error?.description].filter(Boolean).join(' · ') || String(error?.message || 'load gagal');
        reportCast({ phase: 'error', reason: detail, channel: candidate.name });
        return tryNext(`TV menolak sumber ${candidate.name} (${detail}).`);
      });
    } catch (error) {
      console.warn('Cast load error:', error);
      return tryNext('Format siaran ini tidak didukung Chromecast.');
    }
  }, [notify]);

  const loadMediaToCast = useCallback((session, ch) => {
    if (!session || !ch?.url) return;
    const pool = channels.filter(item => item.id === ch.id || canFailoverBetweenChannels(ch, item));
    const candidates = rankCastCandidates(pool.length ? pool : [ch]);
    if (!candidates.length) return;
    const relays = getCastRelayCandidates();
    const attempts = planCastAttempts(candidates, relays, getSameOriginEdgeRelayUrl());
    if (!attempts.length) {
      // Tidak ada jalur yang mungkin: beri alasan jelas, jangan buka layar hitam.
      const preview = buildCastMedia(candidates[0], { headers: candidates[0].headers, relays });
      notify(preview.ok
        ? 'Chromecast tidak bisa memutar kanal ini.'
        : preview.reason, 'error');
      return;
    }
    reportCast({ phase: 'connect', channel: ch.name, url: '', reason: `${attempts.length} percobaan disiapkan` });
    loadCastCandidate(session, attempts[0], attempts, 0);
  }, [channels, loadCastCandidate, notify, reportCast]);

  // Loader terbaru selalu tersedia untuk listener sesi Cast tanpa membuat
  // CastContext diinisialisasi ulang setiap kali daftar channel berubah.
  useEffect(() => { castLoaderRef.current = loadMediaToCast; }, [loadMediaToCast]);

  // Ganti kanal saat sedang casting: kirim kanal baru ke TV.
  useEffect(() => {
    if (!castSession || !channel?.id) return;
    if (castLoadedChannelRef.current === channel.id) return;
    castLoaderRef.current?.(castSession, channel);
  }, [castSession, channel]);

  const requestCastSession = useCallback(() => {
    if (!castContextRef.current) return;
    try {
      castContextRef.current.requestSession().then(session => {
        setCastSession(session);
        setCastDevice(session?.device || null);
        if (channel?.url) {
          castLoaderRef.current?.(session, channel);
        }
      }).catch(error => {
        console.warn('Cast session request failed:', error);
        notify('Gagal membuka sesi Chromecast.', 'error');
      });
    } catch (error) {
      console.warn('Cast session error:', error);
    }
  }, [channel]);

  const stopCastSession = useCallback(() => {
    if (!castContextRef.current) return;
    try {
      castContextRef.current.endCurrentSession(true);
      setCastSession(null);
      setCastDevice(null);
    } catch (error) {
      console.warn('Cast stop error:', error);
    }
  }, []);

  const isCasting = Boolean(castSession);

  const cycleAspectRatio = useCallback(() => {
    setAspectIndex(prev => {
      const next = (prev + 1) % ASPECT_MODES.length;
      notify(`Rasio layar: ${ASPECT_MODES[next].label}`, 'info');
      return next;
    });
  }, [notify]);

  const toggleAudioOnly = useCallback(() => {
    setAudioOnly(prev => {
      const next = !prev;
      notify(next ? 'Mode Audio Saja aktif — hemat baterai & render layar.' : 'Tampilan video diaktifkan kembali.', 'info');
      return next;
    });
  }, [notify]);

  const serverGroup = useMemo(() => {
    if (!currentGroupKey || currentGroupKey.length < 2) return [channel];
    const hasRelay = hasCapableStreamRelay();
    const score = candidate => {
      let rank = 0;
      if (healthStatuses[candidate.id] === 'online') rank -= 20;
      else if (healthStatuses[candidate.id] === 'offline') rank += 50;
      if ((candidate.headers?.referer || candidate.headers?.origin) && !hasRelay) rank += 15;
      if (isEncryptedOxygenStream(candidate.url) && !hasRelay) rank += 25;
      if (candidate.drm?.type === 'widevine') rank += 30;
      if (/^https:\/\//i.test(candidate.url || '')) rank -= 3;
      return rank;
    };
    const pool = channels.filter(item => item.id === channel.id || canFailoverBetweenChannels(channel, item));
    if (!pool.some(item => item.id === channel.id)) pool.unshift(channel);

    // Lock pill ordering once per channel group so Server 1..N never jump positions mid-session when healthStatuses mutates
    if (lockedGroupOrderRef.current.key !== currentGroupKey || lockedGroupOrderRef.current.ids.length === 0) {
      const initialSorted = [...pool].sort((a, b) => score(a) - score(b)).slice(0, 8);
      if (!initialSorted.some(item => item.id === channel.id)) {
        initialSorted[initialSorted.length - 1] = channel;
      }
      lockedGroupOrderRef.current = {
        key: currentGroupKey,
        ids: initialSorted.map(item => item.id),
      };
      return initialSorted;
    }

    const byId = new Map(pool.map(item => [item.id, item]));
    const ordered = lockedGroupOrderRef.current.ids.map(id => byId.get(id)).filter(Boolean);
    for (const extra of pool) {
      if (ordered.length >= 8) break;
      if (!ordered.some(item => item.id === extra.id)) ordered.push(extra);
    }
    if (!ordered.some(item => item.id === channel.id)) {
      if (ordered.length >= 8) ordered[ordered.length - 1] = channel;
      else ordered.push(channel);
    }
    return ordered;
  }, [channel, currentGroupKey, channels, healthStatuses]);

  // Proactively verify unprobed sibling servers in the background when the user opens a multi-server channel
  useEffect(() => {
    if (serverGroup.length <= 1 || typeof onProbeAlternates !== 'function') return;
    const unprobed = serverGroup.filter(
      srv => srv.id !== channel.id && !healthStatuses[srv.id] && !unprobedCheckedIdsRef.current.has(srv.id),
    );
    if (!unprobed.length) return;
    for (const srv of unprobed) unprobedCheckedIdsRef.current.add(srv.id);
    onProbeAlternates(unprobed);
  }, [serverGroup, channel.id, healthStatuses, onProbeAlternates]);

  const alternateChannels = useMemo(
    () => serverGroup.filter(item => item.id !== channel.id),
    [serverGroup, channel.id],
  );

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
    return () => {
      clearTimeout(zapTimerRef.current);
      engine.dispose();
      video.removeEventListener('volumechange', volumeChange);
      engineRef.current = null;
    };
  }, []);

  useEffect(() => { engineRef.current?.setAudioOnly(audioOnly); }, [audioOnly]);

  useEffect(() => { engineRef.current?.switch(channel, preferences); setQualityOpen(false); }, [channel.id]);

  useEffect(() => {
    if (!aligned) return;
    if (status === 'playing') {
      setPreviousVideoError('');
      onHealthUpdate?.(channel.id, 'online');
    } else if (status === 'error') {
      if (/^Video(?: HEVC\/H\.265)? tidak menghasilkan gambar/i.test(playback.error)) setPreviousVideoError(playback.error);
      onHealthUpdate?.(channel.id, 'offline');
      const autoCandidate = alternateChannels.find(item => !failedAutoSwitchIds.current.has(item.id) && healthStatuses[item.id] !== 'offline')
        || alternateChannels.find(item => !failedAutoSwitchIds.current.has(item.id));
      if (autoCandidate) {
        failedAutoSwitchIds.current.add(channel.id);
        callbacks.current.notify?.(`Sumber utama tidak merespons — beralih otomatis ke server cadangan ${autoCandidate.name}…`, 'info');
        onPlay(autoCandidate);
      }
    }
  }, [aligned, status, playback.error, channel.id, alternateChannels, healthStatuses, onHealthUpdate, onPlay]);

  useEffect(() => {
    if (!channels.length || currentIndex < 0) return;
    const prev = channels[(currentIndex - 1 + channels.length) % channels.length];
    const next = channels[(currentIndex + 1) % channels.length];
    const timer = setTimeout(() => { engineRef.current?.client?.prewarm?.([prev, next]); }, 350);
    return () => clearTimeout(timer);
  }, [channel.id, currentIndex, channels]);

  const warmChannel = useCallback(candidate => {
    if (candidate?.url && healthStatuses[candidate.id] !== 'offline') {
      engineRef.current?.client?.prewarm?.([candidate]);
    }
  }, [healthStatuses]);

  useEffect(() => { engineRef.current?.setPreferences(preferences); }, [preferences]);

  useEffect(() => {
    const change = () => {
      const element = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement;
      setNativeFullscreen(Boolean(element) && (element === layoutRef.current || element === stageRef.current));
    };
    document.addEventListener('fullscreenchange', change);
    document.addEventListener('webkitfullscreenchange', change);
    return () => {
      document.removeEventListener('fullscreenchange', change);
      document.removeEventListener('webkitfullscreenchange', change);
    };
  }, []);

  useEffect(() => {
    if (!fullscreen) return undefined;
    // A keyboard shortcut can enter fullscreen while focus is outside the
    // stage; bring remote focus into the controls that remain visible.
    const frame = requestAnimationFrame(() => stageRef.current?.querySelector('[aria-label="Keluar layar penuh"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [fullscreen]);

  const stepChannel = useCallback(direction => {
    if (!channels.length) return;
    // Prefer stepping to non-offline channels so TV remote zapping stays smooth
    const startIdx = Math.max(currentIndex, 0);
    for (let step = 1; step <= channels.length; step++) {
      const candidate = channels[(startIdx + direction * step + channels.length * 2) % channels.length];
      if (healthStatuses[candidate.id] !== 'offline') {
        onPlay(candidate);
        return;
      }
    }
    onPlay(channels[(startIdx + direction + channels.length) % channels.length]);
  }, [channels, currentIndex, healthStatuses, onPlay]);

  const commitZapDigits = useCallback(digits => {
    const num = Number(digits);
    setZapDigits('');
    if (!Number.isFinite(num) || num <= 0) return;
    const target = channels.find(item => item.number === num) || channels[num - 1];
    if (target) {
      onPlay(target);
    } else {
      notify(`Nomor saluran ${num} tidak ditemukan.`, 'info');
    }
  }, [channels, onPlay, notify]);

  const canResume = status === 'stopped' || (playback.paused && !isBusy && status !== 'error');
  const toggleStop = useCallback(() => {
    if (status === 'error') return;
    if (canResume) engineRef.current?.resume();
    else engineRef.current?.stop();
  }, [canResume, status]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    video.muted = !video.muted;
    if (!video.muted && !video.volume) video.volume = 0.8;
    engineRef.current?.clearSoundNotice();
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (viewportFullscreen) { setViewportFullscreen(false); return; }
    const active = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement;
    if (active) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen || document.webkitCancelFullScreen;
      try {
        if (exit) await exit.call(document);
        else notify('Gunakan tombol kembali pada perangkat untuk keluar dari layar penuh.', 'info');
      } catch { notify('Tidak dapat keluar dari layar penuh melalui aplikasi. Gunakan tombol kembali pada perangkat.', 'info'); }
      return;
    }
    try {
      // Layar penuh diminta pada layout (bukan hanya video) supaya panel daftar
      // saluran ikut berada di dalam elemen layar penuh dan bisa muncul di TV.
      const target = layoutRef.current || stageRef.current;
      const request = target?.requestFullscreen || target?.webkitRequestFullscreen || target?.webkitRequestFullScreen;
      if (request) { await request.call(target); return; }
    } catch {
      // Some mobile/TV browsers or embedded previews deny the Fullscreen API.
      // Keep the custom controls and fill the available browser viewport instead.
    }
    setViewportFullscreen(true);
    notify('Layar diperbesar ke area aplikasi; browser ini tidak menyediakan layar penuh perangkat.', 'info');
  }, [notify, viewportFullscreen]);

  useEffect(() => {
    const query = globalThis.matchMedia?.('(max-width: 640px)');
    if (!query) return undefined;
    const update = event => setCompactViewport(event.matches);
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);

  const toggleExpanded = useCallback(() => {
    setExpanded(previous => {
      const next = !previous;
      writeExpandedPlayer(next);
      return next;
    });
  }, []);

  const handleBack = useCallback(() => {
    if (qualityOpen) { closeQuality(); return true; }
    if (statsOpen) { setStatsOpen(false); return true; }
    if (fullscreen || document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement) { toggleFullscreen(); return true; }
    return false;
  }, [closeQuality, fullscreen, qualityOpen, statsOpen, toggleFullscreen]);

  useEffect(() => {
    const handler = event => {
      if (event.defaultPrevented) return;
      const key = remoteKey(event);
      const code = event.keyCode || event.which;
      // Dedicated transport keys on TV remotes are deliberate controls. A
      // generic OK, Space or tap on the picture never stops playback.
      if (key === 'MediaStop' || code === 413) { event.preventDefault(); engineRef.current?.stop(); return; }
      if (key === 'MediaPlay' || code === 415 || key === 'MediaPlayPause') {
        event.preventDefault();
        if (status === 'stopped' || (playback.paused && !isBusy && status !== 'error')) engineRef.current?.resume();
        return;
      }
      if (['AudioVolumeUp', 'VolumeUp', 'AudioVolumeDown', 'VolumeDown'].includes(key) || code === 447 || code === 448) {
        event.preventDefault();
        const video = videoRef.current;
        const up = key === 'AudioVolumeUp' || key === 'VolumeUp' || code === 447;
        video.volume = Math.max(0, Math.min(1, video.volume + (up ? 0.1 : -0.1)));
        video.muted = video.volume === 0;
        return;
      }
      if (key === 'AudioVolumeMute' || key === 'VolumeMute' || code === 449) { event.preventDefault(); toggleMute(); return; }
      const target = event.target;
      if (target instanceof Element && (target.matches('input, select, textarea') || target.isContentEditable || target.closest('[data-player-panel]'))) return;
      if (/^[0-9]$/.test(key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setZapDigits(prev => {
          const next = (prev + key).slice(0, 4);
          clearTimeout(zapTimerRef.current);
          zapTimerRef.current = setTimeout(() => commitZapDigits(next), 900);
          return next;
        });
        return;
      }
      if ((key === 'Enter' || key === 'Select' || key === 'OK') && zapDigits) {
        event.preventDefault();
        clearTimeout(zapTimerRef.current);
        commitZapDigits(zapDigits);
        return;
      }
      if (key.toLowerCase() === 'm') { event.preventDefault(); toggleMute(); }
      if (key.toLowerCase() === 'f') { event.preventDefault(); toggleFullscreen(); }
      if (key.toLowerCase() === 'r') { event.preventDefault(); cycleAspectRatio(); }
      if (key.toLowerCase() === 'a') { event.preventDefault(); toggleAudioOnly(); }
      if (key === 'ChannelUp' || key === 'PageUp' || code === 427) { event.preventDefault(); stepChannel(1); }
      if (key === 'ChannelDown' || key === 'PageDown' || code === 428) { event.preventDefault(); stepChannel(-1); }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [stepChannel, toggleMute, toggleFullscreen, cycleAspectRatio, toggleAudioOnly, commitZapDigits, zapDigits, status, playback.paused, isBusy]);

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
    if (castReportRef.current) data.chromecast = castReportRef.current;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'tivora-diagnostik.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // The quality panel always floats over the video so it never requires a scroll
  // — in both the wide card and the compact card. Only genuinely narrow screens
  // (phones, or a docked DevTools panel) fall back to the inline panel.
  const floatingPanels = fullscreen || !compactViewport;

  const openQualityPanel = useCallback(() => {
    // Di layar penuh panel daftar bisa menutupi tombol/menu; tutup dulu.
    if (fullscreenRef.current) channelsHiderRef.current?.hideNow();
    setQualityOpen(previous => {
      const next = !previous;
      if (next && floatingPanels) {
        // The popover is anchored inside the video, so make sure the video itself
        // is on screen when the panel is opened from below (compact card).
        stageRef.current?.scrollIntoView?.({ block: 'nearest' });
      }
      return next;
    });
  }, [floatingPanels]);

  // Panel kualitas & statistik menutup diri setelah beberapa detik agar tidak
  // menutupi tayangan; klik pada area video memunculkan panel kualitas lagi.
  // Hitungannya juga ditampilkan di dalam panel supaya bisa dipantau langsung.
  useEffect(() => {
    if (!qualityOpen && !statsOpen) { setPanelCountdown(0); return undefined; }
    const startedAt = Date.now();
    setPanelCountdown(Math.round(PANEL_AUTO_HIDE_MS / 1000));
    // Pengaman ganda: interval untuk hitungan di layar, timeout sebagai jaring
    // terakhir bila interval di-throttle browser.
    const hidePanels = () => { setQualityOpen(false); setStatsOpen(false); };
    const tick = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((PANEL_AUTO_HIDE_MS - (Date.now() - startedAt)) / 1000));
      setPanelCountdown(remaining);
      if (remaining <= 0) hidePanels();
    }, 200);
    const failsafe = setTimeout(hidePanels, PANEL_AUTO_HIDE_MS + 150);
    return () => { clearInterval(tick); clearTimeout(failsafe); };
  }, [qualityOpen, statsOpen, panelActivity]);

  const keepPanelsAlive = () => setPanelActivity(count => count + 1);

  // Bilah kontrol (putar, volume, kualitas, layar penuh) menyembunyikan diri
  // setelah beberapa detik menonton, dan muncul lagi saat layar disentuh atau
  // kursor digerakkan — seperti pemutar video pada umumnya.
  const idleHideEligible = status === 'playing' && !playback.paused && !isBusy && !qualityOpen && !statsOpen;

  const armControlsTimer = useCallback(() => {
    clearTimeout(controlsTimerRef.current);
    if (!idleHideEligible) { setControlsVisible(true); return; }
    controlsTimerRef.current = setTimeout(() => setControlsVisible(false), CONTROLS_AUTO_HIDE_MS);
  }, [idleHideEligible]);

  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    const now = Date.now();
    if (now - lastActivityRef.current < 400) return;
    lastActivityRef.current = now;
    armControlsTimer();
  }, [armControlsTimer]);

  useEffect(() => {
    armControlsTimer();
    return () => { clearTimeout(controlsTimerRef.current); };
  }, [armControlsTimer]);

  // Daftar saluran memakai pola yang sama: menyembunyikan diri setelah 6 detik
  // menonton lalu muncul lagi saat kursor, sentuhan, atau keyboard aktif.
  // Saat pengguna berfokus/mengetik di dalam daftar, daftar ditahan tetap tampil.
  const channelsIdleEligible = fullscreen || (status === 'playing' && !isBusy);

  if (!channelsHiderRef.current) {
    channelsHiderRef.current = createIdleHider({
      hideAfterMs: CHANNELS_AUTO_HIDE_MS,
      onChange: next => setChannelsVisible(next),
    });
  }

  // Daftar muncul saat ada interaksi (kursor/sentuhan/tombol) lalu menyembunyi
  // sendiri — termasuk di layar penuh, seperti bilah kontrol.
  const wakeChannels = useCallback(() => { channelsHiderRef.current?.wake(); }, []);
  const revealChannels = useCallback(() => { channelsHiderRef.current?.wake(); }, []);
  const keepChannelsAlive = useCallback(() => { channelsHiderRef.current?.wake(); }, []);
  const hideChannels = useCallback(() => { channelsHiderRef.current?.hideNow(); }, []);
  const pickChannel = useCallback(next => {
    onPlay(next);
    if (fullscreenRef.current) channelsHiderRef.current?.hideNow();
  }, [onPlay]);
  const holdChannels = useCallback(held => { channelsHiderRef.current?.hold(held); }, []);

  useEffect(() => {
    channelsHiderRef.current?.setEligible(channelsIdleEligible);
  }, [channelsIdleEligible, channel.id]);

  useEffect(() => { channelsVisibleRef.current = channelsVisible; }, [channelsVisible]);

  // Masuk layar penuh (native maupun viewport): daftar tampil dulu lalu
  // menyembunyi sendiri setelah hitungan auto-hide.
  useEffect(() => {
    fullscreenRef.current = fullscreen;
    channelsHiderRef.current?.showNow();
    // Bilah kontrol (kualitas, statistik, PiP, rasio, layar penuh) langsung
    // muncul saat masuk/keluar layar penuh, jangan menunggu gerakan kursor.
    setControlsVisible(true);
    armControlsTimer();
  }, [fullscreen, armControlsTimer]);

  useEffect(() => () => { channelsHiderRef.current?.dispose(); }, []);

  useEffect(() => {
    const onKey = () => { wakeControls(); wakeChannels(); };
    globalThis.addEventListener?.('keydown', onKey);
    return () => globalThis.removeEventListener?.('keydown', onKey);
  }, [wakeControls, wakeChannels]);

  // Klik pada video: buka panel, klik berikutnya menutupnya lagi. Selama ~350 ms
  // setelah panel terbuka, klik di dalam panel diabaikan agar klik kedua yang
  // dimaksudkan untuk menutup tidak ikut memilih kualitas.
  const onStageClickCapture = event => {
    if (Date.now() > panelGuardUntilRef.current) return;
    if (!event.target?.closest?.('.quality-panel, .stream-diagnostics')) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onStageClick = event => {
    const target = event.target;
    if (!target?.closest) return;
    // Interaksi di dalam panel menjaga panel tetap terbuka (timer diulang).
    if (target.closest('.quality-panel, .stream-diagnostics')) { keepPanelsAlive(); return; }
    if (target.closest('button, a, input, select, textarea, label, .video-controls')) { wakeControls(); return; }
    wakeControls();
    if (qualityOpen || statsOpen) {
      setQualityOpen(false);
      setStatsOpen(false);
    }
  };

  const statsPanel = floating => (
    <Diagnostics
      state={{ ...playback, fullscreenMode: fullscreen ? (nativeFullscreen ? 'native (Fullscreen API)' : 'viewport (fallback)') : '' }}
      cast={castReport}
      onDownload={downloadDiagnostics}
      onClose={() => setStatsOpen(false)}
      floating={floating}
      autoHideSeconds={floating ? panelCountdown : 0}
    />
  );

  const qualityPanel = floating => (
    <QualityPanel
      key={channel.id}
      channel={channel}
      settings={settings}
      channelQuality={channelQualities[channel.id]}
      overrideCount={Object.keys(channelQualities).length}
      playback={playback}
      onChannelQuality={onChannelQuality}
      onGlobalQuality={onGlobalQuality}
      onSettings={onSettings}
      onClose={closeQuality}
      notify={notify}
      floating={floating}
      autoHideSeconds={floating ? panelCountdown : 0}
    />
  );

  const loadingLabel = status === 'recovering'
    ? 'Menyambungkan kembali…'
    : status === 'buffering'
      ? 'Menjaga siaran tetap berjalan…'
      : playback.mode === 'full'
        ? 'Menyiapkan video kompatibel…'
        : playback.mode === 'audio'
          ? 'Menyesuaikan audio…'
          : 'Menyiapkan tontonan Anda…';

  const zapPreviewChannel = zapDigits
    ? (channels.find(item => item.number === Number(zapDigits)) || channels[Number(zapDigits) - 1] || null)
    : null;
  const playerLiveMeta = extractLiveEventMeta(channel);
  const communityEvent = isCommunityEventSource(channel.sourceUrl);
  const playerEyebrowDetail = communityEvent ? 'ACARA KOMUNITAS · XOILAC'
    : isLiveEventChannel(channel) && playerLiveMeta.repoSources.length > 0
      ? playerLiveMeta.repoSources.join(' / ').toUpperCase()
      : 'PEMUTAR PUTRA';

  return (
    <Modal title={`Pemutar ${channel.name}`} onClose={onClose} onBack={handleBack} closeOnBackdrop={false} hideHeader className={`player-modal ${expanded ? 'player-modal-expanded' : ''} ${viewportFullscreen ? 'player-modal-viewport' : ''}`}>
      <div className="player-header">
        <div>
          <span className="player-eyebrow"><Radio size={14} />CH {String(channel.number || 1).padStart(3, '0')} · {playerEyebrowDetail}</span>
          <span className="player-header-name">{channel.name}</span>
        </div>
        <div className="player-header-tools">
          <button
            type="button"
            className={`player-tool-pill ${sleepMinutes > 0 ? 'active' : ''}`}
            onClick={cycleSleepTimer}
            title="Atur timer tidur otomatis (Mati / 15m / 30m / 60m / 90m)"
          >
            <Clock3 size={13} />
            <span>{sleepMinutes > 0 ? `${sleepRemainingMin || sleepMinutes}m` : 'Timer'}</span>
          </button>
          <button
            type="button"
            className={`player-tool-pill ${audioOnly ? 'active' : ''}`}
            onClick={toggleAudioOnly}
            aria-pressed={audioOnly}
            title="Mode Audio Saja — hemat baterai & render layar (Pintasan: A)"
          >
            <Headphones size={13} />
            <span>Audio</span>
          </button>
          <button
            type="button"
            className={`player-tool-pill ${isCasting ? 'active' : ''}${!castAvailable && !castInitializing ? ' disabled' : ''}`}
            onClick={isCasting ? stopCastSession : requestCastSession}
            aria-pressed={isCasting}
            aria-disabled={!castAvailable && !castInitializing}
            disabled={!castAvailable && !castInitializing}
            title={isCasting
              ? 'Putuskan Chromecast'
              : castInitializing
                ? 'Memuat Chromecast…'
                : castAvailable
                  ? 'Siar ke TV via Chromecast'
                  : 'Chromecast tidak tersedia'}
          >
            <Cast size={13} />
            <span>
              {isCasting
                ? castDevice?.friendlyName || 'TV'
                : castInitializing
                  ? 'Memuat…'
                  : 'Cast'}
            </span>
          </button>
          <button
            type="button"
            className={`player-tool-pill ${aspectMode.id !== 'fit' ? 'active' : ''}`}
            onClick={cycleAspectRatio}
            title="Ubah rasio layar video (Pintasan: R)"
          >
            <Ratio size={13} />
            <span>{aspectMode.label}</span>
          </button>
          <button
            type="button"
            className={`player-tool-pill ${expanded ? 'active' : ''}`}
            onClick={toggleExpanded}
            aria-pressed={expanded}
            title={expanded ? 'Kembalikan pemutar ke ukuran kartu' : 'Bentangkan pemutar ke seluruh layar'}
          >
            {expanded ? <Minimize size={13} /> : <Maximize size={13} />}
            <span>{expanded ? 'Kartu' : 'Penuh'}</span>
          </button>
          <button className="icon-button" onClick={onClose} aria-label="Tutup pemutar"><X size={21} /></button>
        </div>
      </div>

      <div
        ref={layoutRef}
        className={`player-layout ${channelsVisible ? '' : 'channels-hidden'}`}
        onPointerMove={wakeChannels}
        onPointerDown={wakeChannels}
      >
        <div className="player-main">
          <div className={`video-stage aspect-${aspectMode.id} ${audioOnly ? 'is-audio-only' : ''} ${status === 'error' ? 'has-error' : ''} ${viewportFullscreen ? 'is-viewport-fullscreen' : ''} ${controlsVisible ? '' : 'controls-idle'}`} ref={stageRef} role="region" aria-label="Area video" onClick={onStageClick} onClickCapture={onStageClickCapture} onPointerMove={wakeControls} onPointerDown={wakeControls} onMouseMove={wakeControls} onTouchStart={wakeControls} onWheel={wakeControls}>
            <video ref={videoRef} playsInline referrerPolicy="no-referrer" />

            {zapDigits && (
              <div className="video-zap-osd" role="status" aria-live="polite">
                <strong>CH {zapDigits.padStart(3, '0')}</strong>
                <span>{zapPreviewChannel ? zapPreviewChannel.name : 'Saluran tidak tersedia'}</span>
              </div>
            )}

            {audioOnly && status !== 'error' && status !== 'stopped' && (
              <div className="audio-only-overlay">
                <span className="audio-only-icon"><Headphones size={30} /></span>
                <strong>Mode Audio Hemat Daya</strong>
                <p>{channel.name} · {channel.category}</p>
                <button type="button" className="button button-secondary button-small" onClick={event => { event.stopPropagation(); toggleAudioOnly(); }}>
                  Tampilkan Video
                </button>
              </div>
            )}

            {status === 'playing' && (
              <div className="video-live-label">
                <span className="live-dot" />
                {playback.isLive ? (communityEvent ? 'LIVE EDGE' : 'LANGSUNG') : 'VIDEO'}
                {playback.height > 0 && <span>{playback.height}p</span>}
              </div>
            )}

            {isBusy && (
              <div className="video-state">
                <span className="video-loading-icon"><LoaderCircle className="spin" size={32} /></span>
                <strong>{loadingLabel}</strong>
                <p>{channel.name}{playback.metrics.cachedCodec ? ' · profil codec tersimpan' : ''}</p>
                {status === 'recovering' && playback.notice && <small className="recovery-message">{playback.notice}</small>}
              </div>
            )}

            {(status === 'stopped' || (status === 'ready' && playback.paused)) && (
              <button className="big-play-button" onClick={() => engineRef.current?.resume()} aria-label="Mulai putar">
                <Play size={34} fill="currentColor" />
              </button>
            )}

            {status === 'error' && (
              <div className="video-state error-state">
                <span className="video-error-icon"><AlertCircle size={28} /></span>
                <h3>Channel belum dapat diputar</h3>
                <p>{playback.error}</p>
                {previousVideoError && previousVideoError !== playback.error && <p>Server sebelumnya: {previousVideoError}</p>}
                <div>
                  <button className="button button-primary" onClick={() => { setPreviousVideoError(''); engineRef.current?.retry(); }}><RefreshCw size={16} />Coba lagi</button>
                  {nextAlternate && <button className="button button-secondary" onClick={() => onPlay(nextAlternate)}><Play size={14} fill="currentColor" />Server cadangan</button>}
                  <button className="button button-secondary" onClick={() => stepChannel(1)}>Channel lain<ArrowRight size={16} /></button>
                </div>
              </div>
            )}

            {playback.silentAutoplay && status === 'playing' && (
              <button className="sound-notice" onClick={toggleMute}><VolumeX size={15} />Ketuk untuk mengaktifkan suara</button>
            )}

            <div className="video-controls">
              <button className="player-control" onClick={toggleStop} aria-label={canResume ? 'Putar siaran' : 'Hentikan siaran'} title={canResume ? 'Putar siaran' : 'Hentikan siaran'} disabled={status === 'error'}>
                {canResume ? <Play size={20} fill="currentColor" /> : <Square size={18} fill="currentColor" />}
              </button>
              <button className="player-control secondary-control" onClick={() => stepChannel(-1)} aria-label="Channel sebelumnya"><SkipBack size={18} /></button>
              <button className="player-control" onClick={() => stepChannel(1)} aria-label="Channel berikutnya"><SkipForward size={18} /></button>
              <span className="control-divider" />
              <button className="player-control" onClick={toggleMute} aria-label={muted ? 'Aktifkan suara' : 'Matikan suara'}>
                {muted || !volume ? <VolumeX size={19} /> : <Volume2 size={19} />}
              </button>
              <input
                className="volume-slider"
                aria-label="Volume"
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={muted ? 0 : volume}
                onChange={event => {
                  const value = Number(event.target.value);
                  videoRef.current.volume = value;
                  videoRef.current.muted = value === 0;
                }}
              />
              <button className={`live-control ${status === 'playing' ? 'is-playing' : ''}`} disabled={!playback.isLive || !playback.height} onClick={() => engineRef.current?.goLive()} title={communityEvent ? 'Ke bagian terbaru sumber, bukan bukti tayangan langsung' : 'Kembali ke siaran langsung'}>
                <span />{playback.isLive ? 'LIVE' : 'VIDEO'}
              </button>
              <div className="control-spacer" />
              <button className={`player-quality-button ${qualityOpen ? 'active' : ''}`} ref={qualityButtonRef} aria-label="Kualitas streaming" aria-expanded={qualityOpen} onClick={openQualityPanel}>
                <SlidersHorizontal size={16} />
                <span>{playback.height && aligned ? `${playback.height}p` : 'Kualitas'}</span>
                <ChevronDown size={12} />
              </button>
              <button className={`player-control ${statsOpen ? 'active' : ''}`} aria-label="Statistik streaming" aria-expanded={statsOpen} onClick={() => { setQualityOpen(false); if (fullscreenRef.current) channelsHiderRef.current?.hideNow(); setStatsOpen(previous => !previous); keepPanelsAlive(); }} title="Statistik streaming">
                <Activity size={18} />
              </button>
              <button className="player-control secondary-control" onClick={pictureInPicture} aria-label="Picture-in-picture"><PictureInPicture2 size={19} /></button>
              <button className={`player-control fit-screen-control ${aspectMode.id === 'fill' ? 'active' : ''}`} onClick={() => setAspectIndex(aspectMode.id === 'fill' ? 0 : 1)} aria-label={aspectMode.id === 'fill' ? 'Sesuaikan layar' : 'Isi layar'} aria-pressed={aspectMode.id === 'fill'} title={aspectMode.id === 'fill' ? 'Sesuaikan seluruh gambar ke layar' : 'Isi layar (tepi gambar dapat terpotong)'}><Ratio size={19} /></button>
              <button className="player-control" onClick={toggleFullscreen} aria-label={fullscreen ? 'Keluar layar penuh' : 'Layar penuh'}>
                {fullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
              </button>
            </div>
            {fullscreen && !controlsVisible && (
              <button
                type="button"
                className="controls-restore"
                onClick={wakeControls}
                aria-label="Tampilkan kontrol"
                title="Tampilkan kontrol"
              >
                <ChevronDown size={16} style={{ transform: 'rotate(180deg)' }} />
              </button>
            )}
            {qualityOpen && floatingPanels && qualityPanel(true)}
            {statsOpen && floatingPanels && statsPanel(true)}
          </div>

          <div className="playing-info">
            <div className="playing-logo"><ChannelLogo key={channel.id} channel={channel} small /></div>
            <div>
              <div className="playing-title">
                <h2>{channel.name}</h2>
                {channel.quality && <span className="quality-badge" title="Label dari nama channel">{channel.quality}</span>}
                <ChannelHealthBadge status={status === 'playing' || status === 'ready' ? 'online' : status === 'error' ? 'offline' : healthStatuses[channel.id]} compact />
              </div>
              <p>{channel.category}<span>•</span>{channel.sourceName}</p>
              {communityEvent && <p className="community-playback-note" role={communityListingStale ? 'status' : undefined}>{communityListingStale ? 'Daftar acara kedaluwarsa atau berubah; nama pertandingan disembunyikan.' : 'Jadwal dari playlist komunitas; isi tayangan, siaran langsung, dan hak siar belum dipastikan.'}</p>}
              {serverGroup.length > 1 && (
                <div className="alternate-sources-row" role="group" aria-label="Pilihan server siaran">
                  <span><Server size={12} /> Multi-Server:</span>
                  {serverGroup.map((srv, idx) => {
                    const isCurrent = srv.id === channel.id;
                    const srvStatus = isCurrent && (status === 'playing' || status === 'ready')
                      ? 'online'
                      : isCurrent && status === 'error'
                        ? 'offline'
                        : healthStatuses[srv.id];
                    const srvOffline = srvStatus === 'offline' && !isCurrent;
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        className={`alternate-source-pill ${isCurrent ? 'active' : ''} ${srvOffline ? 'is-offline' : ''}`}
                        title={srvOffline ? `${srv.name} sedang offline — ketuk untuk mencoba ulang` : srv.name}
                        onClick={() => { if (!isCurrent) onPlay(srv); }}
                      >
                        {serverVariantBadge(srv, idx)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <button className={`button favorite-player ${favorite ? 'active' : ''}`} onClick={() => onFavorite(channel.id)} aria-pressed={favorite}>
              <Heart size={17} fill={favorite ? 'currentColor' : 'none'} />
              <span>{favorite ? 'Difavoritkan' : 'Favorit'}</span>
            </button>
          </div>

          <div className="playback-quality-summary">
            <span><i />{playback.height && aligned ? `Aktual ${playback.height}p` : 'Mendeteksi resolusi'}</span>
            <span>Preferensi {qualityLabel(quality)} <em>· {Object.hasOwn(channelQualities, channel.id) ? 'channel ini' : 'global'}</em></span>
            <button onClick={openQualityPanel} aria-expanded={qualityOpen} aria-label="Atur kualitas tampilan">Atur<SlidersHorizontal size={12} /></button>
          </div>
          {qualityOpen && !floatingPanels && qualityPanel(false)}
          {statsOpen && !floatingPanels && statsPanel(false)}

          <div className="program-note">
            <ListVideo size={18} />
            <div>
              <strong>{playback.mode ? `Mode kompatibel${playback.metrics.reused ? ' · sesi digunakan kembali' : ''}.` : 'Kontrol penuh & multi-server otomatis.'}</strong>
              <p>{playback.mode === 'audio' ? 'Audio dikonversi ke AAC. Video asli tetap dipertahankan.' : playback.mode === 'full' ? `Video H.264 dan audio AAC. Batas hasil konversi ${playback.conversion?.maxHeight || '…'}p; sumber yang lebih rendah tidak diperbesar.` : 'Ketik angka saluran (0–9) untuk pindah cepat seperti TV, atau pilih Server lain bila jaringan padat.'}{qualityHeight(quality) > (playback.conversion?.serverLimit || Infinity) && playback.mode === 'full' ? ' Preferensi lebih tinggi dibatasi kapasitas konversi server ini.' : ''}</p>
              {playback.notice && !isBusy && <p className="playback-notice">{playback.notice}</p>}
              {playback.conversion?.adaptiveLimited && <button className="text-button accent adaptive-retry" onClick={() => engineRef.current?.retry()}>Coba kualitas pilihan lagi<RefreshCw size={12} /></button>}
            </div>
          </div>

          <div className="player-bottom">
            <span><kbd>0–9</kbd> Nomor CH</span>
            <span><kbd>↑↓←→</kbd> Navigasi</span>
            <span><kbd>CH ±</kbd> Ganti CH</span>
            <span><kbd>R</kbd> Rasio</span>
            <span><kbd>A</kbd> Audio</span>
            <span><kbd>F</kbd> Penuh</span>
            <span><kbd>Esc</kbd> Tutup</span>
          </div>
        </div>
        {!channelsVisible && (
          <button type="button" className="channels-reveal-handle" onClick={revealChannels} aria-label="Tampilkan daftar saluran" title="Tampilkan daftar saluran">
            <ListVideo size={15} />
            <span>Daftar</span>
          </button>
        )}
        <PlayerChannels channels={channels} selectedId={channel.id} healthStatuses={healthStatuses} onPlay={pickChannel} onWarm={warmChannel} onInteract={keepChannelsAlive} onHoldChange={holdChannels} overlay={fullscreen} onClose={hideChannels} />
      </div>
    </Modal>
  );
}
