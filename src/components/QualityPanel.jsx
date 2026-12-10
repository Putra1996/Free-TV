import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe2, Info, MonitorPlay, SlidersHorizontal, X } from 'lucide-react';
import { BUFFER_PROFILES, QUALITY_OPTIONS, qualityHeight, qualityLabel } from '../../lib/streaming.mjs';

export function SettingSwitch({ checked, onChange, label }) {
  return <button type="button" className={`toggle ${checked ? 'on' : ''}`} role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}><span /></button>;
}

export default function QualityPanel({ channel, settings, channelQuality, overrideCount, playback, onChannelQuality, onGlobalQuality, onSettings, onClose, notify, floating = false, autoHideSeconds = 0 }) {
  const [scope, setScope] = useState('channel');
  const [draft, setDraft] = useState(channelQuality || 'inherit');
  const panel = useRef(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => panel.current?.querySelector('.quality-scope button')?.focus());
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose(); } };
    document.addEventListener('keydown', escape, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', escape, true); };
  }, []);
  const chooseScope = value => { setScope(value); setDraft(value === 'global' ? settings.quality : channelQuality || 'inherit'); };
  const target = draft === 'inherit' ? settings.quality : draft;
  const requested = qualityHeight(target);
  const sourceMax = Math.max(playback.sourceHeight || 0, ...(playback.available || []), 0);
  const limit = playback.capabilities?.maxTranscodeHeight;
  const save = () => {
    if (scope === 'global') { onGlobalQuality(draft, true); notify('Kualitas global diterapkan ke semua channel. Pengaturan khusus direset.'); }
    else { onChannelQuality(channel.id, draft); notify(draft === 'inherit' ? 'Channel ini kembali mengikuti kualitas global.' : `Preferensi ${qualityLabel(draft)} disimpan untuk ${channel.name}.`); }
    onClose?.();
  };
  return <section className={`quality-panel ${floating ? 'floating' : ''}`} data-player-panel ref={panel} aria-label="Pengaturan kualitas streaming">
    <header><span className="quality-panel-icon"><SlidersHorizontal size={19} /></span><div><h3>Kualitas, sesuai pilihan Anda.</h3><p>Resolusi yang diputar tetap mengikuti kemampuan sumber.</p></div><button type="button" className="icon-button" aria-label="Tutup pengaturan kualitas" onClick={onClose}><X size={18} /></button></header>
    <div className="quality-scope" role="group" aria-label="Lingkup pengaturan kualitas"><button type="button" aria-pressed={scope === 'channel'} className={scope === 'channel' ? 'active' : ''} onClick={() => chooseScope('channel')}><MonitorPlay size={15} />Channel ini</button><button type="button" aria-pressed={scope === 'global'} className={scope === 'global' ? 'active' : ''} onClick={() => chooseScope('global')}><Globe2 size={15} />Semua channel</button></div>
    <div className="quality-choice-grid" role="group" aria-label="Pilihan resolusi">{(scope === 'channel' ? [{ value: 'inherit', label: 'Ikuti pengaturan global', short: 'Global', height: 0 }, ...QUALITY_OPTIONS] : QUALITY_OPTIONS).map(item => <button type="button" key={item.value} aria-label={item.label} aria-pressed={draft === item.value} className={`quality-choice ${draft === item.value ? 'selected' : ''}`} onClick={() => setDraft(item.value)}><strong>{item.short}</strong><span>{item.value === 'inherit' ? qualityLabel(settings.quality) : item.height ? `${item.height}p` : item.value === 'auto' ? 'Menyesuaikan' : 'Dari sumber'}</span>{draft === item.value && <Check size={12} />}</button>)}</div>
    <div className="quality-source-facts"><span>Diputar<strong>{playback.height ? `${playback.height}p` : 'Belum tersedia'}</strong></span><span>Sumber<strong>{sourceMax ? `hingga ${sourceMax}p` : 'Mendeteksi…'}</strong></span><span>Varian<strong>{playback.available?.length ? playback.available.map(height => `${height}p`).join(' · ') : 'Mengikuti sumber'}</strong></span></div>
    {requested > 0 && sourceMax > 0 && requested > sourceMax && <p className="quality-info"><Info size={14} />Pilihan {requested}p akan memakai kualitas tertinggi yang tersedia ({sourceMax}p). Tidak ada peningkatan resolusi buatan.</p>}
    {requested > (limit || 2160) && <p className="quality-info"><Info size={14} />4K/QHD asli dapat diputar langsung. Jika konversi video diperlukan, server ini dibatasi {limit}p.</p>}
    <div className="quality-panel-options"><div><span><strong>Adaptif saat jaringan/perangkat melambat</strong><small>Menyesuaikan jaringan dan frame video, hingga kualitas pilihan. Nonaktifkan untuk pilihan tetap.</small></span><SettingSwitch label="Adaptif di pemutar" checked={settings.adaptive} onChange={value => onSettings(previous => ({ ...previous, adaptive: value }))} /></div><label><span><strong>Profil buffer</strong><small>Lebih stabil menambah jeda dari siaran langsung.</small></span><select aria-label="Profil buffer di pemutar" className="form-select" value={settings.bufferProfile} onChange={event => onSettings(previous => ({ ...previous, bufferProfile: event.target.value }))}>{BUFFER_PROFILES.map(profile => <option key={profile.value} value={profile.value}>{profile.label}</option>)}</select></label></div>
    <footer><p>{scope === 'global' ? `Berlaku untuk semua channel${overrideCount ? ` dan mereset ${overrideCount} pengaturan khusus` : ''}.` : `Disimpan untuk ${channel.name}.`}</p><button type="button" className="button button-primary" onClick={save}><Check size={15} />{scope === 'global' ? 'Terapkan ke semua' : 'Terapkan ke channel'}</button></footer>
    {floating && <small className="panel-auto-hint">Panel menutup otomatis{autoHideSeconds > 0 ? ` dalam ${autoHideSeconds} detik` : ''} · klik di layar untuk menutup.</small>}
  </section>;
}
