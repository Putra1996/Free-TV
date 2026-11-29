import { useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Check, FileUp, Link2, ListVideo, LoaderCircle, Plus, ShieldCheck, Upload, X } from 'lucide-react';
import Modal from './Modal.jsx';
import { api } from '../lib/library.js';
import { EXAMPLE_SOURCES } from '../../lib/playlist.mjs';

export default function ImportDialog({ onClose, onImported, initialSource }) {
  const [tab, setTab] = useState('url');
  const [name, setName] = useState(initialSource?.name || '');
  const [url, setUrl] = useState(initialSource?.url || '');
  const [file, setFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef(null);

  const chooseFile = candidate => {
    setError('');
    if (!candidate) return;
    if (!/\.(m3u|m3u8)$/i.test(candidate.name)) { setError('Pilih file dengan ekstensi .m3u atau .m3u8.'); return; }
    if (candidate.size > 8 * 1024 * 1024) { setError('Ukuran file maksimal 8 MB.'); return; }
    setFile(candidate);
    if (!name) setName(candidate.name.replace(/\.(m3u8?)$/i, ''));
  };

  const submit = async event => {
    event.preventDefault();
    setError('');
    if (tab === 'file' && !file) { setError('Pilih file playlist terlebih dahulu.'); return; }
    if (tab === 'url') {
      try { const parsed = new URL(url.trim()); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); }
      catch { setError('Masukkan URL lengkap yang diawali http:// atau https://.'); return; }
    }
    setBusy(true);
    try {
      const result = tab === 'url'
        ? await api('/api/playlist', { name, url: url.trim(), fresh: true })
        : await api('/api/playlist/file', { name, filename: file.name, content: await file.text() });
      onImported(result);
    } catch (caught) { setError(caught.message); }
    finally { setBusy(false); }
  };

  return <Modal title="Hiburan dimulai dari sini." description="Tambahkan playlist Anda, kami siapkan channelnya." onClose={onClose} locked={busy} className="import-modal">
    <form onSubmit={submit}>
      <div className="dialog-tabs" role="tablist" aria-label="Metode impor playlist">
        <button type="button" role="tab" aria-selected={tab === 'url'} className={tab === 'url' ? 'active' : ''} onClick={() => { setTab('url'); setError(''); }} disabled={busy}><Link2 size={17} />Dari URL</button>
        <button type="button" role="tab" aria-selected={tab === 'file'} className={tab === 'file' ? 'active' : ''} onClick={() => { setTab('file'); setError(''); }} disabled={busy}><FileUp size={17} />Unggah file</button>
      </div>
      <label className="field-label" htmlFor="playlist-name">Nama playlist <span>opsional</span></label>
      <input id="playlist-name" className="form-input" value={name} onChange={event => setName(event.target.value)} placeholder="Misalnya, TV di rumah" maxLength={100} disabled={busy} />
      {tab === 'url' ? <>
        <label className="field-label" htmlFor="playlist-url">URL playlist</label>
        <div key="url-entry" className="input-with-icon"><Link2 size={18} /><input id="playlist-url" data-autofocus className="form-input" value={url} onChange={event => setUrl(event.target.value)} placeholder="https://contoh.com/playlist.m3u8" autoComplete="off" spellCheck={false} disabled={busy} required /></div>
        <p className="field-hint">Mendukung M3U, M3U8, dan URL yang menghasilkan playlist.</p>
        <div className="example-sources"><p>COBA PLAYLIST CONTOH</p>{EXAMPLE_SOURCES.map((source, index) => <button key={source.url} type="button" disabled={busy} onClick={() => { setUrl(source.url); setName(source.name); setError(''); }}><span className="example-source-icon"><ListVideo size={17} /></span><span><b>{source.name}</b><small>{index === 0 ? '190.60.57.58 · Playlist M3U8' : 'aspaltvpasti.top · URL PHP'}</small></span><ArrowUpRight size={16} /></button>)}</div>
      </> : <>
        <label className="field-label">File playlist</label>
        <div className={`upload-dropzone ${dragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`} onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!busy) chooseFile(event.dataTransfer.files[0]); }}>
          {file ? <><span className="upload-icon"><Check size={25} /></span><strong>{file.name}</strong><span>{(file.size / 1024).toFixed(1)} KB · Siap diimpor</span><button className="text-button" type="button" disabled={busy} onClick={() => fileInput.current.click()}>Pilih file lain</button></> : <><span className="upload-icon"><Upload size={26} /></span><strong>Tarik playlist ke sini</strong><span>atau pilih dari perangkat Anda</span><button type="button" className="button button-secondary" onClick={() => fileInput.current.click()} disabled={busy}>Pilih file</button><small>.M3U atau .M3U8 · Maks. 8 MB</small></>}
          <input ref={fileInput} type="file" accept=".m3u,.m3u8" onChange={event => chooseFile(event.target.files[0])} hidden disabled={busy} aria-label="Pilih file playlist" />
        </div>
      </>}
      {error && <div className="inline-alert error" role="alert"><AlertCircle size={18} /><span>{error}</span></div>}
      <div className="import-note"><ShieldCheck size={16} /><p>Gunakan playlist yang Anda miliki izin untuk akses. Tivora tidak menyediakan atau menjual siaran TV.</p></div>
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose} disabled={busy}>Batal</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? <LoaderCircle size={17} className="spin" /> : <Plus size={17} />}{busy ? 'Membaca playlist…' : 'Tambahkan playlist'}</button></div>
    </form>
  </Modal>;
}
