import { memo } from 'react';
import { Clock3, Heart, Play, RefreshCw, WifiOff } from 'lucide-react';
import ChannelLogo, { brandFor } from './ChannelLogo.jsx';
import { extractLiveEventMeta, isLiveEventChannel } from '../../lib/playlist.mjs';

export function ChannelHealthBadge({ status, compact = false }) {
  if (!status || status === 'unknown') return null;
  const label = status === 'online' ? 'Online' : status === 'offline' ? 'Offline' : 'Cek…';
  const title = status === 'online'
    ? 'Channel aktif dan siap diputar sekarang'
    : status === 'offline'
      ? 'Sumber siaran sedang offline — tidak dapat dibuka'
      : 'Memeriksa ketersediaan siaran secara realtime…';
  return (
    <span className={`channel-health-badge is-${status} ${compact ? 'is-compact' : ''}`} title={title} aria-label={`Status ${label}`}>
      <i aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

const ChannelCard = memo(function ChannelCard({ channel, favorite, healthStatus, onFavorite, onPlay, onWarm, onRecheck, showQuality = true, watchedAt }) {
  const isOffline = healthStatus === 'offline';
  const isChecking = healthStatus === 'checking';
  const liveMeta = extractLiveEventMeta(channel);
  const scheduleLabel = liveMeta.schedule;
  const isLiveItem = isLiveEventChannel(channel);
  const metaSubtitle = watchedAt
    || (isLiveItem && (liveMeta.repoSources.length > 0 || liveMeta.arenaLabel)
      ? [liveMeta.repoSources.join(', '), liveMeta.arenaLabel || channel.category].filter(Boolean).join(' · ')
      : channel.category);

  return (
    <article
      className={`channel-card ${favorite ? 'is-favorite' : ''} ${isOffline ? 'is-channel-offline' : ''} ${healthStatus === 'online' ? 'is-channel-online' : ''}`}
      data-brand={brandFor(channel.name)}
    >
      <button
        type="button"
        className="channel-play"
        data-channelplay="true"
        aria-disabled={isOffline || undefined}
        onFocus={() => { if (!isOffline) onWarm?.(channel); }}
        onClick={() => onPlay(channel)}
        aria-label={isOffline ? `${channel.name} sedang offline` : `Tonton ${channel.name}`}
      >
        <div className="channel-art">
          <span className="channel-number">{String(channel.number || 1).padStart(3, '0')}</span>
          <ChannelHealthBadge status={healthStatus} />
          <ChannelLogo channel={channel} />
          {scheduleLabel && (
            <span className="channel-schedule-pill" title={`Jadwal siaran: ${scheduleLabel}`}>
              <Clock3 size={10} />
              <span>{scheduleLabel}</span>
            </span>
          )}
          <span className={`channel-hover-play ${isOffline ? 'is-offline-hover' : ''}`}>
            {isOffline ? <WifiOff size={18} /> : <Play size={20} fill="currentColor" />}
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
        </div>
      </button>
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
