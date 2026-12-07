import { memo, useState } from 'react';
import { Clock3, RefreshCw } from 'lucide-react';
import ChannelLogo, { brandFor } from './ChannelLogo.jsx';
import { formatProgrammeWindow, programmeStatus } from '../../lib/programme-guide.mjs';
import { extractLiveEventMeta, isCommunityEventSource, isLiveEventChannel } from '../../lib/playlist.mjs';

export function ChannelHealthBadge({ status, compact = false }) {
  if (!status || status === 'unknown') return null;
  const label = status === 'online' ? 'Online' : status === 'offline' ? 'Offline' : 'Cek…';
  const title = status === 'online'
    ? 'Sumber merespons pemeriksaan. Identitas gambar, codec dan hak siar belum dipastikan.'
    : status === 'offline'
      ? 'Sumber belum merespons pemeriksaan — klik untuk mencoba atau beralih ke cadangan yang cocok'
      : 'Memeriksa respons sumber…';
  // Titik status dibuat lewat CSS (::before) supaya tiap kartu tidak menambah
  // elemen DOM: 36 kartu = 36 elemen lebih sedikit, tanpa perubahan tampilan.
  return (
    <span className={`channel-health-badge is-${status} ${compact ? 'is-compact' : ''}`} title={title} aria-label={`Status ${label}`}>
      {label}
    </span>
  );
}

const ChannelCard = memo(function ChannelCard({ channel, favorite, healthStatus, onFavorite, onPlay, onWarm, onRecheck, showQuality = true, watchedAt, programmes = [], now = Date.now() }) {
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleLimit, setScheduleLimit] = useState(30);
  const isOffline = healthStatus === 'offline';
  const isChecking = healthStatus === 'checking';
  // Tooltip hanya untuk status yang butuh tindakan/keterangan; kartu Online
  // tidak diberi tooltip agar tidak mengganggu saat kursor melintas.
  const healthTitle = healthStatus === 'offline'
    ? 'Status sumber: belum merespons pemeriksaan — klik untuk mencoba memutar'
    : healthStatus === 'checking' ? 'Status sumber: sedang diperiksa…' : undefined;
  const liveMeta = extractLiveEventMeta(channel);
  const isLiveItem = isLiveEventChannel(channel);
  const communityEvent = isCommunityEventSource(channel.sourceUrl);
  const metaSubtitle = watchedAt
    || (communityEvent ? `${channel.sourceName || 'Acara komunitas'} · ${channel.category}`
      : isLiveItem && liveMeta.repoSources.length > 0
        ? `${liveMeta.repoSources.join(', ')} · ${channel.category}`
        : channel.category);
  const preview = programmes[0];

  return (
    <article
      className={`channel-card ${programmes.length ? 'has-programmes' : ''} ${favorite ? 'is-favorite' : ''} ${isOffline ? 'is-channel-offline' : ''} ${healthStatus === 'online' ? 'is-channel-online' : ''}`}
      data-brand={brandFor(channel.name)}
      data-health={healthStatus || 'unknown'}
      title={healthTitle}
    >
      <button
        type="button"
        className="channel-play"
        data-channelplay="true"
        onFocus={() => { if (!isOffline) onWarm?.(channel); }}
        onClick={() => onPlay(channel)}
        aria-label={`Tonton ${channel.name}`}
      >
        <div className="channel-art">
          <span className="channel-number">{String(channel.number || 1).padStart(3, '0')}</span>
          <ChannelLogo channel={channel} />
        </div>
        <div className="channel-details">
          <span className="channel-name">{channel.name}</span>
          <span className="channel-meta">
            <span className={isLiveItem && liveMeta.repoSources.length > 0 ? 'channel-meta-live-source' : undefined}>{metaSubtitle}</span>
            <span className="channel-meta-badges">
              <ChannelHealthBadge status={healthStatus} compact />
              {showQuality && channel.quality && <em>{channel.quality}</em>}
            </span>
          </span>
          {communityEvent && <span className="channel-event-note"><Clock3 size={11} /> Jadwal playlist komunitas · tayangan dan hak siar belum dipastikan</span>}
          {preview && <span className="channel-programme-preview">
            <span className="programme-preview-status"><Clock3 size={11} />{programmeStatus(preview, now) === 'current' ? 'Menurut jadwal · sedang tayang' : 'Mendatang'}</span>
            <strong title={preview.title}>{preview.title}</strong>
            <span>{formatProgrammeWindow(preview)}</span>
            <small>{preview.sourceName}</small>
          </span>}
        </div>
      </button>
      {programmes.length > 1 && <div className="channel-programme-list">
        <button type="button" className="channel-programme-toggle" aria-expanded={scheduleOpen} onClick={() => setScheduleOpen(open => !open)}>
          {scheduleOpen ? 'Tutup jadwal' : `Lihat ${programmes.length} jadwal`}
        </button>
        {scheduleOpen && <>
          <ol>
            {programmes.slice(0, scheduleLimit).map((item, index) => <li key={`${item.start}-${item.title}-${index}`}>
              <strong>{item.title}</strong>
              <span>{programmeStatus(item, now) === 'current' ? 'Sedang tayang' : 'Mendatang'} · {formatProgrammeWindow(item)}</span>
              <small>{item.sourceName}</small>
            </li>)}
          </ol>
          {programmes.length > scheduleLimit && <button type="button" className="channel-programme-toggle" onClick={() => setScheduleLimit(limit => limit + 30)}>Tampilkan jadwal lainnya</button>}
        </>}
      </div>}
      {isOffline && onRecheck && (
        <button
          type="button"
          className="channel-recheck-chip"
          title="Tes ulang status siaran sekarang"
          aria-label={`Cek ulang status ${channel.name}`}
          disabled={isChecking}
          onClick={event => {
            event.stopPropagation();
            onRecheck(channel);
          }}
        >
          <RefreshCw size={11} className={isChecking ? 'spin' : ''} />
          <span>Cek</span>
        </button>
      )}
      <button
        type="button"
        className={`channel-favorite ${favorite ? 'selected' : ''}`}
        onClick={() => onFavorite(channel.id)}
        aria-label={`${favorite ? 'Hapus' : 'Tambahkan'} ${channel.name} ${favorite ? 'dari' : 'ke'} favorit`}
        aria-pressed={favorite}
        title={favorite ? 'Hapus dari favorit' : 'Tambah ke favorit'}
      >
      </button>
    </article>
  );
});

export default ChannelCard;

export function ChannelSkeleton() {
  return <div className="channel-card skeleton-card" aria-hidden="true"><div className="skeleton skeleton-logo" /><div className="skeleton skeleton-name" /><div className="skeleton skeleton-meta" /></div>;
}

const GRID_KEYS = { ArrowLeft: 'prev', ArrowRight: 'next', ArrowDown: 'down', ArrowUp: 'up' };

// Arrow-key navigation runs inside a keydown handler, so it must stay off the
// layout-critical path: the button list and the column count are cached per grid
// and only rebuilt when the grid's contents or width actually change.
export function navigateChannelGrid(event) {
  const direction = GRID_KEYS[event.key];
  if (!direction || !event.target.dataset.channelplay) return;
  const grid = event.currentTarget;
  const width = grid.clientWidth;
  let cache = grid.__channelNavCache;
  if (!cache || cache.width !== width) cache = grid.__channelNavCache = { width, columns: 0, buttons: null, size: -1 };
  if (!cache.buttons || cache.size !== grid.childElementCount) {
    cache.buttons = [...grid.querySelectorAll('[data-channelplay]')];
    cache.size = grid.childElementCount;
  }
  if (!cache.columns) cache.columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
  const index = cache.buttons.indexOf(event.target);
  if (index < 0) return;
  const step = direction === 'down' ? cache.columns : direction === 'up' ? -cache.columns : direction === 'next' ? 1 : -1;
  const next = cache.buttons[index + step];
  if (next) { event.preventDefault(); next.focus(); }
}
