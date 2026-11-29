import { memo } from 'react';
import { Heart, Play } from 'lucide-react';
import ChannelLogo, { brandFor } from './ChannelLogo.jsx';

const ChannelCard = memo(function ChannelCard({ channel, favorite, onFavorite, onPlay, onWarm, showQuality = true, watchedAt }) {
  return <article className={`channel-card ${favorite ? 'is-favorite' : ''}`} data-brand={brandFor(channel.name)} onPointerEnter={() => onWarm?.(channel)}>
    <button className="channel-play" data-channelplay="true" onFocus={() => onWarm?.(channel)} onClick={() => onPlay(channel)} aria-label={`Tonton ${channel.name}`}>
      <div className="channel-art">
        <span className="channel-number">{String(channel.number).padStart(3, '0')}</span>
        <ChannelLogo channel={channel} />
        <span className="channel-hover-play"><Play size={20} fill="currentColor" /></span>
      </div>
      <div className="channel-details">
        <span className="channel-name">{channel.name}</span>
        <span className="channel-meta"><span>{watchedAt || channel.category}</span>{showQuality && channel.quality && <em>{channel.quality}</em>}</span>
      </div>
    </button>
    <button className={`channel-favorite ${favorite ? 'selected' : ''}`} onClick={() => onFavorite(channel.id)} aria-label={`${favorite ? 'Hapus' : 'Tambahkan'} ${channel.name} ${favorite ? 'dari' : 'ke'} favorit`} aria-pressed={favorite} title={favorite ? 'Hapus dari favorit' : 'Tambah ke favorit'}><Heart size={15} fill={favorite ? 'currentColor' : 'none'} /></button>
  </article>;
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
