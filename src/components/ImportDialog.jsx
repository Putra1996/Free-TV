import { useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Check, ClipboardPaste, Download, FileUp, Link2, ListVideo, LoaderCircle, Plus, Radio, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import Modal from './Modal.jsx';
import { api } from '../lib/library.js';
import { EXAMPLE_SOURCES, inferCategory, sanitizePlaylistUrlInput, stableId } from '../../lib/playlist.mjs';
// Live event harian dari tvstreamindonesia.my.id, disajikan sebagai M3U oleh
// Berkas M3U yang diperbarui GitHub Actions tiap 15 menit (lihat
// scripts/sync-tvstream.mjs). URL ditulis langsung di sini supaya buildernya
// tidak ikut ke chunk eager.
const LIVE_EVENT_FEED = {
  name: 'Live Event TVStream',
  repoTag: 'TVStream',
  url: 'https://raw.githubusercontent.com/Putra1996/Free-TV/main/public/live/tvstream.m3u',
};

export default function ImportDialog({ onClose, onImported, onLoadRecommendedPack, initialSource }) {
  const [tab, setTab] = useState(initialSource?.tab || 'url');
  const [name, setName] = useState(initialSource?.name || '');
  const [url, setUrl] = useState(initialSource?.url || '');
  const [file, setFile] = useState(null);
  const [rawText, setRawText] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [streamCategory, setStreamCategory] = useState('Otomatis');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [protectedDownloadUrl, setProtectedDownloadUrl] = useState('');
  const fileInput = useRef(null);

  const chooseFile = candidate => {
    setError('');
    setProtectedDownloadUrl('');
    if (!candidate) return;
    if (/\.(exe|apk|zip|rar|7z|mp4|mkv|avi|jpg|jpeg|png|gif|pdf)$/i.test(candidate.name)) {
      setError('Pilih file teks playlist (.m3u, .m3u8, .txt, .php, atau .json).');
      return;
    }
    if (candidate.size > 8 * 1024 * 1024) { setError('Ukuran file maksimal 8 MB.'); return; }
    setFile(candidate);
    if (!name) setName(candidate.name.replace(/\.(m3u8?|txt|php|json)$/i, ''));
  };

  const validateHttpUrl = value => {
    try {
      const cleaned = sanitizePlaylistUrlInput(value);
      const parsed = new URL(cleaned);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
      return parsed;
    } catch { return null; }
  };

  const handleLoadPack = async () => {
    if (!onLoadRecommendedPack || busy) return;
    setError('');
    setBusy(true);
    try {
      await onLoadRecommendedPack();
    } catch (caught) {
      setError(caught.message || 'Gagal memuat paket playlist rekomendasi.');
    } finally {
      setBusy(false);
    }
  };

  const submit = async event => {
    event.preventDefault();
    setError('');
    setProtectedDownloadUrl('');
    if (tab === 'file' && !file) { setError('Pilih file playlist terlebih dahulu.'); return; }
    if (tab === 'url') {
      if (!validateHttpUrl(url)) { setError('Masukkan URL lengkap yang diawali http:// atau https://.'); return; }
    }
    if (tab === 'text') {
      if (!rawText.trim()) { setError('Tempelkan isi playlist M3U/M3U8 terlebih dahulu.'); return; }
      if (new Blob([rawText]).size > 8 * 1024 * 1024) { setError('Teks playlist maksimal 8 MB.'); return; }
    }
    if (tab === 'channel') {
      if (!validateHttpUrl(streamUrl)) { setError('Masukkan URL stream langsung yang diawali http:// atau https://.'); return; }
    }
    setBusy(true);
    try {
      let result;
      if (tab === 'url') {
        const cleanUrl = sanitizePlaylistUrlInput(url);
        result = await api('/api/playlist', { name, url: cleanUrl, fresh: true });
      } else if (tab === 'file') {
        result = await api('/api/playlist/file', { name, filename: file.name, content: await file.text() });
      } else if (tab === 'text') {
        const label = name.trim() || 'Playlist tempel';
        result = await api('/api/playlist/file', { name: label, filename: `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'playlist'}.m3u8`, content: rawText });
      } else {
        const cleanStream = sanitizePlaylistUrlInput(streamUrl);
        const channelTitle = name.trim() || new URL(cleanStream).hostname;
        const groupAttr = streamCategory !== 'Otomatis' ? ` group-title="${streamCategory.replace(/"/g, '')}"` : '';
        const m3u = `#EXTM3U\n#EXTINF:-1${groupAttr},${channelTitle}\n${cleanStream}\n`;
        const parsed = await api('/api/playlist/file', { name: `Channel · ${channelTitle}`, filename: `${stableId(cleanStream)}.m3u8`, content: m3u });
        result = { ...parsed, id: `pl-direct-${stableId(cleanStream)}`, name: `Channel · ${channelTitle}` };
      }
      onImported(result);
    } catch (caught) {
      setError(caught.message);
      if (caught?.downloadableUrl) setProtectedDownloadUrl(caught.downloadableUrl);
    }
    finally { setBusy(false); }
  };

  return <Modal title="Hiburan dimulai dari sini." description="Tambahkan playlist M3U/M3U8, tautan PHP/OTT Navigator, atau alamat stream langsung Anda." onClose={onClose} locked={busy} className="import-modal">
    <form onSubmit={submit}>
      <div className="dialog-tabs" role="tablist" aria-label="Metode impor playlist">
        <button type="button" role="tab" aria-selected={tab === 'url'} className={tab === 'url' ? 'active' : ''} onClick={() => { setTab('url'); setError(''); }} disabled={busy}><Link2 size={16} />Dari URL</button>
        <button type="button" role="tab" aria-selected={tab === 'file'} className={tab === 'file' ? 'active' : ''} onClick={() => { setTab('file'); setError(''); }} disabled={busy}><FileUp size={16} />Unggah file</button>
        <button type="button" role="tab" aria-selected={tab === 'text'} className={tab === 'text' ? 'active' : ''} onClick={() => { setTab('text'); setError(''); }} disabled={busy}><ClipboardPaste size={16} />Tempel M3U</button>
        <button type="button" role="tab" aria-selected={tab === 'channel'} className={tab === 'channel' ? 'active' : ''} onClick={() => { setTab('channel'); setError(''); }} disabled={busy}><Radio size={16} />Stream langsung</button>
      </div>
      <label className="field-label" htmlFor="playlist-name">{tab === 'channel' ? 'Nama channel' : 'Nama playlist'} <span>opsional</span></label>
      <input id="playlist-name" className="form-input" value={name} onChange={event => setName(event.target.value)} placeholder={tab === 'channel' ? 'Misalnya, Berita Nasional HD' : 'Misalnya, TV di rumah'} maxLength={100} disabled={busy} />
      {tab === 'url' ? <>
        <label className="field-label" htmlFor="playlist-url">URL playlist</label>
        <div key="url-entry" className="input-with-icon"><Link2 size={18} /><input id="playlist-url" data-autofocus className="form-input" value={url} onChange={event => setUrl(event.target.value)} onBlur={() => { if (url.trim()) setUrl(sanitizePlaylistUrlInput(url)); }} placeholder="https://contoh.com/playlist.m3u8 atau .../get.php" autoComplete="off" spellCheck={false} disabled={busy} required /></div>
        <p className="field-hint">Mendukung M3U, M3U8, `.php`, shortlink & Xtream `m3u_plus`.</p>
        <div className="example-sources">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '6px' }}>
            <p style={{ margin: 0 }}>REPO TERINTEGRASI & PLAYLIST PILIHAN</p>
            {onLoadRecommendedPack && (
              <button type="button" className="text-button accent" disabled={busy} onClick={handleLoadPack} style={{ fontSize: '12px', padding: '2px 6px' }}>
                <Sparkles size={13} />Muat semua {EXAMPLE_SOURCES.length} repo
              </button>
            )}
          </div>
          {[...EXAMPLE_SOURCES, LIVE_EVENT_FEED].map(source => <button key={source.url} type="button" disabled={busy} onClick={() => { setUrl(source.url); setName(source.name); setError(''); setProtectedDownloadUrl(''); }}><span className="example-source-icon"><ListVideo size={17} /></span><span><b>{source.name}{source.repoTag && <em className="repo-mini-badge">{source.repoTag}</em>}</b><small>{source.description || 'Playlist M3U / M3U8'}</small></span><ArrowUpRight size={16} /></button>)}
        </div>
      </> : tab === 'file' ? <>
        <label className="field-label">File playlist</label>
        <div className={`upload-dropzone ${dragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`} onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!busy) chooseFile(event.dataTransfer.files[0]); }}>
          {file ? <><span className="upload-icon"><Check size={25} /></span><strong>{file.name}</strong><span>{(file.size / 1024).toFixed(1)} KB · Siap diimpor</span><button className="text-button" type="button" disabled={busy} onClick={() => fileInput.current.click()}>Pilih file lain</button></> : <><span className="upload-icon"><Upload size={26} /></span><strong>Tarik playlist ke sini</strong><span>atau pilih file M3U / get.php dari perangkat Anda</span><button type="button" className="button button-secondary" onClick={() => fileInput.current.click()} disabled={busy}>Pilih file</button><small>.M3U, .M3U8, .TXT, .PHP, atau .JSON · Maks. 8 MB</small></>}
          <input ref={fileInput} type="file" accept=".m3u,.m3u8,.txt,.php,.json,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain,*/*" onChange={event => chooseFile(event.target.files[0])} hidden disabled={busy} aria-label="Pilih file playlist" />
        </div>
      </> : tab === 'text' ? <>
        <label className="field-label" htmlFor="playlist-raw">Isi teks M3U / M3U8</label>
        <textarea key="raw-entry" id="playlist-raw" data-autofocus className="form-textarea" rows={6} value={rawText} onChange={event => setRawText(event.target.value)} placeholder={'#EXTM3U\n#EXTINF:-1 group-title="Berita",Nama Channel\nhttps://contoh.com/live/index.m3u8'} spellCheck={false} disabled={busy} />
        <p className="field-hint">Salin & tempel daftar `#EXTM3U` / `#EXTINF` langsung tanpa perlu menyimpan file terlebih dahulu.</p>
      </> : <>
        <label className="field-label" htmlFor="direct-stream-url">URL stream langsung</label>
        <div key="stream-entry" className="input-with-icon"><Radio size={18} /><input id="direct-stream-url" data-autofocus className="form-input" value={streamUrl} onChange={event => setStreamUrl(event.target.value)} placeholder="https://contoh.com/live/stream.m3u8" autoComplete="off" spellCheck={false} disabled={busy} required /></div>
        <label className="field-label" htmlFor="direct-stream-category">Kategori channel</label>
        <select id="direct-stream-category" className="form-select full-width-select" value={streamCategory} onChange={event => setStreamCategory(event.target.value)} disabled={busy}>
          {['Otomatis', 'TV Indonesia', 'Live Event', 'Sepak Bola', 'Olahraga', 'Berita', 'Film', 'Hiburan', 'Anak-anak', 'Dokumenter', 'Musik', 'Religi', 'Edukasi', 'TV Internasional'].map(cat => <option key={cat} value={cat}>{cat === 'Otomatis' ? `Otomatis (${inferCategory(name || 'Channel')})` : cat}</option>)}
        </select>
        <p className="field-hint">Mendukung tautan siaran HLS (.m3u8), MPEG-DASH (.mpd), MPEG-TS (.ts), FLV, atau MP4/WebM publik.</p>
      </>}
      {error && (
        <div className="inline-alert error" role="alert">
          <AlertCircle size={18} />
          <div>
            <span>{error}</span>
            {protectedDownloadUrl && (
              <div style={{ marginTop: '8px' }}>
                <a
                  href={protectedDownloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-button accent"
                  onClick={() => { setTab('file'); setError(''); }}
                >
                  <Download size={14} />Buka tautan untuk unduh file playlist, lalu unggah di sini
                </a>
              </div>
            )}
          </div>
        </div>
      )}
      <div className="import-note"><ShieldCheck size={16} /><p>Gunakan playlist yang Anda miliki izin untuk akses. Putra tidak menyediakan atau menjual siaran TV.</p></div>
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose} disabled={busy}>Batal</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? <LoaderCircle size={17} className="spin" /> : <Plus size={17} />}{busy ? 'Membaca playlist…' : 'Tambahkan playlist'}</button></div>
    </form>
  </Modal>;
}
