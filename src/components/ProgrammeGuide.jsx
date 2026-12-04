import { Clock3, RefreshCw } from 'lucide-react';
import { GUIDE_SOURCE_NAME, GUIDE_URL } from '../../lib/programme-guide.mjs';
import { timeAgo } from '../lib/library.js';

export default function ProgrammeGuide({ guide, status, scheduleFilter, searchScope, onScheduleFilter, onSearchScope }) {
  let statusText = 'Panduan tidak tersedia. Coba perbarui atau periksa koneksi.';
  if (guide.loading) statusText = guide.guide ? 'Memperbarui panduan…' : 'Memuat panduan acara…';
  else if (status === 'stale') statusText = 'Panduan kedaluwarsa; jadwal lama disembunyikan.';
  else if (status === 'ready') statusText = `Panduan diperbarui ${timeAgo(guide.fetchedAt)}.`;

  return (
    <section className="programme-guide" aria-label="Panduan acara">
      <div className="programme-guide-header">
        <div>
          <h2><Clock3 size={16} /> Jadwal acara</h2>
          <p aria-live="polite">{statusText} Sumber: <a href={GUIDE_URL} target="_blank" rel="noopener noreferrer">{GUIDE_SOURCE_NAME}</a>.</p>
          <p>Jadwal komunitas untuk saluran yang cocok, hingga 7 hari, dalam WIB; dapat berubah dan tidak memastikan tayangan, hak siar, atau pemutaran.</p>
        </div>
        <button type="button" className="status-recheck-button" onClick={guide.refresh} disabled={guide.loading}>
          <RefreshCw size={13} className={guide.loading ? 'spin' : ''} /> Perbarui jadwal
        </button>
      </div>
      <div className="programme-guide-filters">
        <div className="programme-time-filters" role="group" aria-label="Filter waktu acara">
          {[
            ['all', 'Semua waktu'],
            ['current', 'Sedang tayang'],
            ['upcoming', 'Mendatang'],
          ].map(([value, label]) => (
            <button key={value} type="button" className={`status-pill ${scheduleFilter === value ? 'active' : ''}`} aria-pressed={scheduleFilter === value} onClick={() => onScheduleFilter(value)}>{label}</button>
          ))}
        </div>
        <label className="programme-scope">Cari berdasarkan
          <select aria-label="Cari berdasarkan" value={searchScope} onChange={event => onSearchScope(event.target.value)}>
            <option value="all">Channel dan acara</option>
            <option value="channel">Nama channel</option>
            <option value="programme">Judul atau kategori acara</option>
          </select>
        </label>
      </div>
    </section>
  );
}
