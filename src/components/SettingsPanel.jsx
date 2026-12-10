import { ArrowUpRight, Monitor, MonitorPlay, Moon, ShieldCheck, Sun } from 'lucide-react';
import { EXAMPLE_SOURCES } from '../../lib/playlist.mjs';
import { PERF_MODE_OPTIONS, resolvePerfMode } from '../lib/device-profile.js';
import ChannelAudit from './ChannelAudit.jsx';
import StreamingSettings from './StreamingSettings.jsx';
import { BrandMark, Toggle } from './ui-bits.jsx';

// Seluruh halaman Pengaturan dimuat malas: JSX-nya panjang tetapi tidak dipakai
// saat membuka aplikasi, mengetik di pencarian, atau berpindah channel.
export default function SettingsPanel({ library, hideOffline, setConfirmation, notify, perfPreference, setPerfPreference, deviceClass, onHelp }) {
  return (
    <div className="settings-layout">
    <div className="settings-main">
      <section className="settings-card">
        <div className="settings-card-heading">
          <span>{library.resolvedTheme === 'light' ? <Sun size={20} /> : <Moon size={20} />}</span>
          <div><h2>Tampilan & Tema</h2><p>Antarmuka minimalis tanpa gambar berat — nyaman dalam Mode Gelap maupun Mode Terang.</p></div>
        </div>
        <div className="setting-row theme-setting-row">
          <div>
            <strong>Mode warna aplikasi</strong>
            <p>Saat ini aktif: <b>{library.resolvedTheme === 'light' ? 'Mode Terang' : 'Mode Gelap'}</b>. Tersimpan otomatis di perangkat Anda.</p>
          </div>
          <div className="theme-segmented" role="group" aria-label="Pilih tema tampilan">
            <button type="button" className={library.theme === 'dark' ? 'active' : ''} aria-pressed={library.theme === 'dark'} onClick={() => library.setTheme('dark')}><Moon size={14} /><span>Gelap</span></button>
            <button type="button" className={library.theme === 'light' ? 'active' : ''} aria-pressed={library.theme === 'light'} onClick={() => library.setTheme('light')}><Sun size={14} /><span>Terang</span></button>
            <button type="button" className={library.theme === 'system' ? 'active' : ''} aria-pressed={library.theme === 'system'} onClick={() => library.setTheme('system')}><Monitor size={14} /><span>Sistem</span></button>
          </div>
        </div>
        <div className="setting-row">
          <div><strong>Sembunyikan otomatis saluran Offline</strong><p>Hanya tampilkan channel yang aktif atau belum gagal verifikasi di beranda & katalog.</p></div>
          <Toggle label="Sembunyikan otomatis saluran Offline" checked={hideOffline} onChange={value => library.setSettings(previous => ({ ...previous, hideOffline: value }))} />
        </div>
      </section>
      <StreamingSettings settings={library.settings} sources={library.sources} channelQualities={library.channelQualities} onSettings={library.setSettings} onChannelQuality={library.setChannelQuality} onGlobalQuality={library.applyGlobalQuality} confirm={setConfirmation} notify={notify} />
      <ChannelAudit channels={library.channels} notify={notify} />
      <section className="settings-card"><div className="settings-card-heading"><span><MonitorPlay size={21} /></span><div><h2>Pemutaran</h2><p>Atur pengalaman menonton yang paling nyaman dan hemat RAM.</p></div></div>
        <div className="setting-row"><div><strong>Putar otomatis</strong><p>Langsung putar setelah Anda memilih channel Online.</p></div><Toggle label="Putar otomatis" checked={library.settings.autoplay} onChange={value => library.setSettings(previous => ({ ...previous, autoplay: value }))} /></div>
        <div className="setting-row"><div><strong>Mulai tanpa suara</strong><p>Aktifkan suara kapan pun Anda siap.</p></div><Toggle label="Mulai tanpa suara" checked={library.settings.muted} onChange={value => library.setSettings(previous => ({ ...previous, muted: value }))} /></div>
        <div className="setting-row"><div><strong>Mode kompatibel otomatis</strong><p>Konversi audio MP2/AC3 ke AAC saat browser memerlukannya.</p></div><Toggle label="Mode kompatibel otomatis" checked={library.settings.compatibility} onChange={value => library.setSettings(previous => ({ ...previous, compatibility: value }))} /></div>
        <div className="setting-row">
          <div><strong>Mode tampilan</strong><p>Mode ringan mematikan blur, animasi, dan bayangan berat — untuk TV atau perangkat lambat. Terdeteksi: <em>{deviceClass === 'standard' ? 'perangkat biasa' : 'TV / perangkat lambat'}</em>.</p></div>
          <select className="form-select" value={perfPreference} onChange={event => { const next = event.target.value; setPerfPreference(next); notify(next === 'auto' ? `Mode tampilan otomatis: ${resolvePerfMode('auto', deviceClass) === 'lite' ? 'ringan' : 'penuh'}.` : `Mode tampilan: ${next === 'lite' ? 'ringan' : 'penuh'}.`); }}>
            {PERF_MODE_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </div>
        <div className="setting-row"><div><strong>Tampilkan label kualitas</strong><p>Tampilkan HD, FHD, dan 4K dari nama channel.</p></div><Toggle label="Tampilkan label kualitas" checked={library.settings.showQuality} onChange={value => library.setSettings(previous => ({ ...previous, showQuality: value }))} /></div>
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span><ShieldCheck size={21} /></span><div><h2>Perangkat & privasi</h2><p>Koleksi Anda disimpan di browser ini, bukan akun online.</p></div></div>
        <div className="setting-row"><div><strong>Riwayat menonton</strong><p>{library.history.length} channel tersimpan di riwayat.</p></div><button type="button" className="button button-secondary button-small" disabled={!library.history.length} onClick={() => setConfirmation({ title: 'Bersihkan riwayat menonton?', description: 'Riwayat di perangkat ini akan dihapus. Playlist dan favorit tidak akan berubah.', actionLabel: 'Bersihkan riwayat', action: () => { library.setHistory([]); notify('Riwayat menonton dibersihkan.'); } })}>Bersihkan</button></div>
        <div className="setting-row"><div><strong>Daftar favorit</strong><p>{library.favorites.length} channel ditandai sebagai favorit.</p></div><button type="button" className="button button-secondary button-small" disabled={!library.favorites.length} onClick={() => setConfirmation({ title: 'Kosongkan daftar favorit?', description: 'Semua penanda favorit akan dihapus. Playlist Anda tetap tersimpan.', actionLabel: 'Kosongkan favorit', action: () => { library.setFavorites([]); notify('Daftar favorit dikosongkan.'); } })}>Kosongkan</button></div>
      </section>
    </div>
    <aside className="about-card"><BrandMark /><h2>TV minimalis, fitur penuh.</h2><p>Terintegrasi dengan repositori GeulisTV, Bone TV, Goblog TV &amp; Nusantara dengan pemindai Online/Offline realtime dan arsitektur hemat RAM.</p><div className="about-version"><span>Versi aplikasi</span><strong>2.4.0 · Minimalis</strong></div><div className="about-version"><span>Repositori bundel</span><strong>{EXAMPLE_SOURCES.length} Repo Aktif</strong></div><div className="about-version"><span>Mesin pemutar</span><strong>Multi-Server HLS / DASH / TS</strong></div><div className="about-note"><ShieldCheck size={18} /><p>Hak siar sumber komunitas tidak dijamin. Putra tidak melewati DRM tertutup atau memuat gambar latar berat.</p></div><button type="button" className="text-button" onClick={() => onHelp()}>Panduan &amp; pintasan<ArrowUpRight size={15} /></button></aside>
  </div>
  );
}
