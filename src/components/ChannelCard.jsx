import { memo, useState } from 'react';
import { Clock3, Heart, Play, RefreshCw } from 'lucide-react';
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
  return (
    <span className={`channel-health-badge is-${status} ${compact ? 'is-compact' : ''}`} title={title} aria-label={`Status ${label}`}>
      <i aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

const ChannelCard = memo(function ChannelCard({ channel, favorite, healthStatus, onFavorite, onPlay, onWarm, onRecheck, showQuality = true, watchedAt, programmes = [], now = Date.now() }) {
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleLimit, setScheduleLimit] = useState(30);
  const isOffline = healthStatus === 'offline';
  const isChecking = healthStatus === 'checking';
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
          <ChannelHealthBadge status={healthStatus} />
          <ChannelLogo channel={channel} />
          <span className={`channel-hover-play ${isOffline ? 'is-offline-hover' : ''}`}>
            <Play size={20} fill="currentColor" />
          </span>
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
        <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
      </button>
    </article>
  );
});

export default ChannelCard;

export function ChannelSkeleton() {
  return <div className="channel-card skeleton-card" aria-hidden="true"><div className="skeleton skeleton-logo" /><div className="skeleton skeleton-name" /><div className="skeleton skeleton-meta" /></div>;
}

export function navigateChannelGrid(event) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key) || !event.target.dataset.channelplay) return;
  const buttons = [...event.currentTarget.querySelectorAll('[data-channelplay]')];
  const index = buttons.indexOf(event.target);
  const columns = getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').length;
  const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: columns, ArrowUp: -columns }[event.key];
  const next = buttons[index + offset];
  if (next) { event.preventDefault(); next.focus(); }
}
