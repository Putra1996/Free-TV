// Pengendali Google Cast di sisi pemancar (sender).
//
// Modul ini diimpor secara DINAMIS dari tombol Cast (lihat
// src/components/Player.jsx), jadi bundel awal pemutar tidak ikut membawa
// logika Cast sama sekali — penting untuk TV box dan HP RAM kecil.
//
// Catatan lapangan yang membentuk isi modul ini:
// - CastContext hanya boleh disiapkan sekali. Dulu inisialisasi mengikuti kanal
//   aktif sehingga tiap ganti kanal menambah listener sesi; satu sesi lalu
//   menerima beberapa LOAD yang saling membatalkan dan TV berhenti di layar
//   "Default Media Receiver" tanpa gambar.
// - Receiver hanya menerima URL. Tipe media harus benar (MPEG-TS/MP4/DASH tidak
//   boleh dilaporkan sebagai HLS) atau receiver memilih dekoder yang salah.
// - TV lambat butuh lebih dari 12 detik untuk menarik playlist lewat relay.

import { buildCastMedia, castFailureHint, castStartTimeoutMs, planCastAttempts, rankCastCandidates } from './cast-media.js';
import { getCastRelayCandidates, getSameOriginEdgeRelayUrl } from './https-relay.js';

export const CAST_NAMESPACE = 'urn:x-cast:com.putra.freetv';

let sdkPromise = null;

// Satu promise untuk seluruh halaman: memuat skrip Cast dua kali berarti dua
// CastContext dan sesi ganda.
export function loadCastSdk() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.cast?.framework) return Promise.resolve(true);
  if (!sdkPromise) {
    sdkPromise = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
      script.onload = () => resolve(Boolean(window.cast?.framework));
      script.onerror = () => { sdkPromise = null; resolve(false); };
      document.head.appendChild(script);
    });
  }
  return sdkPromise;
}

export function createCastController({
  appId = 'CC1AD845',
  getChannel = () => null,
  getChannels = () => [],
  canFailover = () => false,
  onSession = () => {},
  onReport = () => {},
  onNotify = () => {},
} = {}) {
  let context = null;
  let session = null;
  let watchdog = null;
  let loadedChannelId = null;
  let abandoned = false;

  const report = patch => onReport(patch);
  const clearWatchdog = () => {
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = null;
    }
  };

  // Semua percobaan gagal: tutup sesi supaya TV tidak tertinggal di splash
  // receiver kosong, lalu beri petunjuk yang bisa ditindaklanjuti di HP.
  const fail = reason => {
    clearWatchdog();
    report({ phase: 'error', reason });
    onNotify(`${reason} ${castFailureHint(appId)}`, 'error');
    abandoned = true;
    try {
      context?.endCurrentSession?.(true);
    } catch (error) {
      console.warn('Cast end session failed:', error);
    }
  };

  function send(currentSession, attempts, index) {
    if (!currentSession || typeof chrome === 'undefined' || !chrome.cast?.media) return Promise.resolve(false);
    const attempt = attempts[index];
    const candidate = attempt?.channel;
    if (!candidate) return Promise.resolve(false);

    const media = buildCastMedia(candidate, {
      headers: candidate.headers,
      relays: attempt.relays,
      sameOriginRelay: attempt.sameOriginRelay,
      forceDirect: Boolean(attempt.direct),
    });
    if (!media.ok) {
      onNotify(media.reason, 'error');
      report({ phase: 'error', reason: media.reason, channel: candidate.name });
      return Promise.resolve(false);
    }

    report({
      phase: 'loading',
      channel: candidate.name,
      url: media.url,
      viaRelay: media.viaRelay,
      attempt: index + 1,
      total: attempts.length,
      reason: '',
    });

    const tryNext = reason => {
      clearWatchdog();
      const nextIndex = index + 1;
      if (nextIndex < attempts.length) {
        const next = attempts[nextIndex];
        onNotify(`${reason} Mencoba ${next.channel.name}${next.relays.length ? ' lewat relay lain' : ''}…`, 'info');
        return send(currentSession, attempts, nextIndex);
      }
      fail(`${reason} Tidak ada server lain yang bisa dipakai Chromecast.`);
      return Promise.resolve(false);
    };

    const mediaInfo = new chrome.cast.media.MediaInfo(media.url, media.contentType);
    mediaInfo.streamType = chrome.cast.media.StreamType.LIVE;
    mediaInfo.metadata = new chrome.cast.media.GenericMediaMetadata();
    mediaInfo.metadata.title = media.title;
    mediaInfo.metadata.subtitle = media.subtitle;
    if (media.image) mediaInfo.metadata.images = [{ url: media.image }];
    // Dibaca receiver khusus (public/cast-receiver.html) untuk banner kanal.
    mediaInfo.customData = { channelName: candidate.name, channelId: candidate.id, viaRelay: media.viaRelay, logoUrl: media.image || undefined };

    return currentSession.load(new chrome.cast.media.LoadRequest(mediaInfo)).then(castMedia => {
      loadedChannelId = candidate.id;
      let bufferHits = 0;
      let playing = false;
      const armWatchdog = () => {
        clearWatchdog();
        if (playing) return;
        watchdog = setTimeout(() => {
          if (playing) return;
          report({ phase: 'timeout', reason: 'TV tidak mulai memutar', channel: candidate.name });
          tryNext(`TV tidak mulai memutar ${candidate.name}.`);
        }, castStartTimeoutMs(index));
      };

      if (castMedia?.addUpdateListener) {
        const onUpdate = updated => {
          if (!updated) return;
          const state = updated.playerState;
          if (state === chrome.cast.media.PlayerState.BUFFERING) {
            // Masih menarik playlist/segmen: jangan bunuh percobaan ini.
            if (bufferHits < 3) { bufferHits += 1; armWatchdog(); }
            return;
          }
          if (state === chrome.cast.media.PlayerState.PLAYING || Number(updated.currentTime || 0) > 0.4) {
            if (playing) return;
            playing = true;
            clearWatchdog();
            report({ phase: 'playing', reason: '', channel: candidate.name });
            return;
          }
          const failed = state === chrome.cast.media.PlayerState.IDLE
            && updated.idleReason === chrome.cast.media.IdleReason.ERROR;
          if (!failed) return;
          try { updated.removeUpdateListener?.(onUpdate); } catch { /* diabaikan */ }
          report({ phase: 'error', reason: `idle:${updated.idleReason || 'ERROR'}`, channel: candidate.name });
          tryNext(`TV gagal memutar ${candidate.name}.`);
        };
        castMedia.addUpdateListener(onUpdate);
      }

      armWatchdog();
      onNotify(media.viaRelay
        ? `Siaran ${candidate.name} dikirim ke TV lewat relay agar header sumber ikut terkirim.`
        : `Siaran ${candidate.name} diputar langsung di TV.`, 'info');
      return true;
    }).catch(error => {
      console.warn('Cast load failed:', error);
      const detail = [error?.code, error?.description].filter(Boolean).join(' · ') || String(error?.message || 'load gagal');
      report({ phase: 'error', reason: detail, channel: candidate.name });
      return tryNext(`TV menolak sumber ${candidate.name} (${detail}).`);
    });
  }

  function load(channel) {
    if (!session) return;
    if (!channel?.url) return;
    const pool = getChannels().filter(item => item.id === channel.id || canFailover(channel, item));
    const candidates = rankCastCandidates(pool.length ? pool : [channel]);
    if (!candidates.length) return;
    const relays = getCastRelayCandidates();
    const attempts = planCastAttempts(candidates, relays, getSameOriginEdgeRelayUrl());
    if (!attempts.length) {
      const preview = buildCastMedia(candidates[0], { headers: candidates[0].headers, relays });
      onNotify(preview.ok ? 'Chromecast tidak bisa memutar kanal ini.' : preview.reason, 'error');
      return;
    }
    if (loadedChannelId === channel.id) return;
    report({ phase: 'connect', channel: channel.name, url: '', reason: `${attempts.length} percobaan` });
    send(session, attempts, 0);
  }

  function onSessionStateChanged(event) {
    const state = event?.sessionState;
    if (state === cast.framework.SessionState.SESSION_STARTED) {
      session = context.getCurrentSession();
      onSession(session, session?.device || null);
      if (session && typeof session.addMessageListener === 'function') {
        try {
          session.addMessageListener(CAST_NAMESPACE, (_namespace, message) => {
            let payload = message;
            if (typeof message === 'string') {
              try { payload = JSON.parse(message); } catch { return; }
            }
            if (!payload || typeof payload !== 'object') return;
            if (payload.type === 'error') report({ phase: 'error', reason: String(payload.reason || 'Receiver melaporkan error') });
            else if (payload.type === 'playing') report({ phase: 'playing', reason: '' });
          });
        } catch (error) {
          console.warn('Cast message listener failed:', error);
        }
      }
      const current = getChannel();
      if (current?.url && loadedChannelId !== current.id) load(current);
    } else if (state === cast.framework.SessionState.SESSION_ENDED) {
      clearWatchdog();
      session = null;
      loadedChannelId = null;
      onSession(null, null);
      if (abandoned) abandoned = false;
      else onNotify('Putaran Chromecast diakhiri.', 'info');
    } else if (state === cast.framework.SessionState.SESSION_FAILED) {
      session = null;
      onSession(null, null);
      onNotify('Gagal terhubung ke Chromecast.', 'error');
    }
  }

  async function init() {
    const ok = await loadCastSdk();
    if (!ok) throw new Error('Cast SDK gagal dimuat');
    if (context) return { ready: true };
    context = cast.framework.CastContext.getInstance();
    const options = new cast.framework.CastOptions();
    options.receiverApplicationId = appId;
    options.autoJoinPolicy = chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED;
    context.setOptions(options);
    context.addEventListener(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, onSessionStateChanged);
    return { ready: true };
  }

  function request() {
    if (!context) return;
    try {
      context.requestSession()?.catch?.(error => {
        console.warn('Cast session request failed:', error);
        onNotify('Gagal membuka sesi Chromecast.', 'error');
      });
    } catch (error) {
      console.warn('Cast session error:', error);
      onNotify('Chromecast tidak bisa dibuka di perangkat ini.', 'error');
    }
  }

  function stop() {
    clearWatchdog();
    loadedChannelId = null;
    session = null;
    try {
      context?.endCurrentSession?.(true);
    } catch (error) {
      console.warn('Cast stop error:', error);
    }
  }

  return { init, request, stop, load };
}
