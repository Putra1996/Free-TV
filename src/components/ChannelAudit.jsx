import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Gauge, OctagonX, Square, WifiOff } from 'lucide-react';
import { getCachedChannelHealth, setCachedChannelHealth } from '../lib/channel-health.js';
import {
  AUDIT_BUCKET_META,
  auditProblems,
  auditReportJSON,
  auditRowsToCsv,
  auditSummarySentence,
  auditChannels,
  bucketLabel,
  inspectChannelStream,
  summarizeAudit,
} from '../lib/stream-audit.js';

// Audit mendalam dijalankan dari browser pengguna karena hanya di sana terlihat
// jaringan, CORS, dan perilaku relay yang sebenarnya. Setiap kanal diperiksa
// sampai segmen pertama agar "playlist hidup, segmen mati" ikut terdeteksi.
const CONCURRENCY = 3;
const MAX_ROWS_SHOWN = 80;

function downloadText(filename, text, type) {
  try {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  } catch {
    return false;
  }
}

const bucketIcon = bucket => {
  if (bucket === 'online') return <CheckCircle2 size={14} />;
  if (bucket === 'relay' || bucket === 'app') return <Gauge size={14} />;
  if (bucket === 'network') return <WifiOff size={14} />;
  if (bucket === 'server' || bucket === 'rights') return <OctagonX size={14} />;
  return <AlertTriangle size={14} />;
};

export default function ChannelAudit({ channels = [], notify = () => {} }) {
  const [scope, setScope] = useState('problem');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, current: null });
  const [rows, setRows] = useState([]);
  const [finishedAt, setFinishedAt] = useState(0);
  const controllerRef = useRef(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const problemChannels = useMemo(
    () => channels.filter(channel => channel?.url && getCachedChannelHealth(channel.id) !== 'online'),
    [channels],
  );

  const targetChannels = scope === 'all' ? channels : problemChannels;
  const summary = useMemo(() => summarizeAudit(rows), [rows]);
  const problems = useMemo(() => auditProblems(rows), [rows]);
  const shownProblems = problems.slice(0, MAX_ROWS_SHOWN);

  const run = useCallback(async () => {
    const list = targetChannels.filter(channel => channel?.url);
    if (!list.length) {
      notify('Tidak ada kanal untuk diaudit pada cakupan ini.');
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRunning(true);
    setRows([]);
    setFinishedAt(0);
    setProgress({ done: 0, total: list.length, current: null });
    try {
      const result = await auditChannels({
        channels: list,
        concurrency: CONCURRENCY,
        signal: controller.signal,
        inspect: channel => inspectChannelStream(channel, { signal: controller.signal }),
        onProgress: state => setProgress({ done: state.done, total: state.total, current: state.current }),
      });
      setRows(result);
      setFinishedAt(Date.now());
      // Sinkronkan cache kesehatan supaya kartu kanal tidak bertentangan
      // dengan hasil audit.
      for (const row of result) {
        if (!row.id) continue;
        setCachedChannelHealth(row.id, row.bucket === 'online' ? 'online' : row.bucket === 'unknown' ? 'unknown' : 'offline');
      }
      const final = summarizeAudit(result);
      notify(`Audit selesai: ${final.online} online, ${final.serverSide} masalah server, ${final.appSide} masalah aplikasi.`);
    } catch (error) {
      if (error?.name !== 'AbortError') notify(`Audit gagal: ${error?.message || 'kesalahan tidak diketahui'}.`);
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setRunning(false);
      setProgress(state => ({ ...state, current: null }));
    }
  }, [notify, targetChannels]);

  const stop = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setRunning(false);
    notify('Audit dihentikan.');
  }, [notify]);

  const exportCsv = () => {
    if (!rows.length) return;
    const ok = downloadText(`audit-kanal-${new Date().toISOString().slice(0, 10)}.csv`, auditRowsToCsv(rows), 'text/csv;charset=utf-8');
    notify(ok ? 'Laporan CSV diunduh.' : 'Browser menolak unduhan otomatis.');
  };

  const exportJson = () => {
    if (!rows.length) return;
    const ok = downloadText(`audit-kanal-${new Date().toISOString().slice(0, 10)}.json`, auditReportJSON(rows), 'application/json');
    notify(ok ? 'Laporan JSON diunduh.' : 'Browser menolak unduhan otomatis.');
  };

  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <section className="settings-card audit-card">
      <div className="settings-card-heading">
        <span><Gauge size={21} /></span>
        <div>
          <h2>Audit kesehatan kanal</h2>
          <p>Periksa setiap kanal dari perangkat ini sampai segmen pertama, lalu pisahkan mana yang <b>server sumbernya mati</b> dan mana yang <b>bug aplikasi</b> (relay, validasi, jaringan).</p>
        </div>
      </div>
      <div className="setting-row">
        <div>
          <strong>Cakupan pemeriksaan</strong>
          <p>{scope === 'all' ? `${channels.length} kanal di perpustakaan Anda` : `${problemChannels.length} kanal yang belum terverifikasi Online`} · {CONCURRENCY} pemeriksaan paralel</p>
        </div>
        <div className="audit-scope">
          <select className="form-select" value={scope} onChange={event => setScope(event.target.value)} disabled={running}>
            <option value="problem">Kanal bermasalah saja</option>
            <option value="all">Semua kanal</option>
          </select>
          {running
            ? <button type="button" className="button button-secondary button-small" onClick={stop}><Square size={14} /> Hentikan</button>
            : <button type="button" className="button button-small" onClick={run}><Gauge size={14} /> Mulai audit</button>}
        </div>
      </div>

      {(running || progress.total > 0) && (
        <div className="audit-progress" role="status" aria-live="polite">
          <div className="audit-progress-bar"><span style={{ width: `${percent}%` }} /></div>
          <p>
            {running ? 'Memeriksa' : 'Diperiksa'} {progress.done}/{progress.total} kanal ({percent}%)
            {progress.current ? ` · ${progress.current.name}` : ''}
          </p>
        </div>
      )}

      {rows.length > 0 && (
        <>
          <p className="audit-summary-line">{auditSummarySentence(rows)}</p>
          <div className="audit-chips">
            {['online', 'server', 'rights', 'network', 'relay', 'app', 'unknown'].map(bucket => (
              summary[bucket] ? (
                <span key={bucket} className={`audit-chip audit-chip-${bucket}`} title={AUDIT_BUCKET_META[bucket].hint}>
                  {bucketIcon(bucket)}{AUDIT_BUCKET_META[bucket].label}: <b>{summary[bucket]}</b>
                </span>
              ) : null
            ))}
          </div>
          <div className="audit-verdict">
            <p><b>{summary.serverSide}</b> masalah di sisi server/penyedia — tidak bisa diperbaiki aplikasi.</p>
            <p><b>{summary.appSide}</b> masalah di sisi aplikasi/jaringan perangkat — bisa diperbaiki di sini.</p>
          </div>
          {shownProblems.length > 0 ? (
            <div className="audit-table-wrap">
              <table className="audit-table">
                <thead>
                  <tr><th>Kanal</th><th>Kategori</th><th>Detail</th></tr>
                </thead>
                <tbody>
                  {shownProblems.map(row => (
                    <tr key={`${row.id}-${row.url}`} className={`audit-row-${row.bucket}`}>
                      <td>{row.name}{row.group ? <small> · {row.group}</small> : null}</td>
                      <td><span className={`audit-chip audit-chip-${row.bucket}`}>{bucketIcon(row.bucket)}{bucketLabel(row.bucket)}</span></td>
                      <td>{row.detail}{row.statusCode ? ` (HTTP ${row.statusCode}${row.via ? ` · ${row.via}` : ''})` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {problems.length > shownProblems.length && <p className="audit-more">+{problems.length - shownProblems.length} kanal lain ada di berkas laporan.</p>}
            </div>
          ) : (
            <p className="audit-all-good"><CheckCircle2 size={16} /> Semua kanal yang diperiksa bisa diputar.</p>
          )}
          <div className="audit-actions">
            <button type="button" className="button button-secondary button-small" onClick={exportCsv}><Download size={14} /> Unduh CSV</button>
            <button type="button" className="button button-secondary button-small" onClick={exportJson}><Download size={14} /> Unduh JSON</button>
            {finishedAt ? <small>Terakhir: {new Date(finishedAt).toLocaleTimeString('id-ID')}</small> : null}
          </div>
        </>
      )}
      <p className="audit-note">Setiap kanal memakai kuota relay. Mulai dari “kanal bermasalah saja”, lalu jalankan “semua kanal” saat relay sedang longgar.</p>
    </section>
  );
}
