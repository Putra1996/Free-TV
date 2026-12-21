// Menyaring playlist pihak ketiga agar hanya memuat kanal yang bisa diputar
// jujur di browser: tanpa pemalsuan Referer/User-Agent dan tanpa server lisensi
// DRM pihak ketiga (Vision+, Vidio, RCTI+ lewat proksi).
// User-Agent tidak ikut dinilai: aplikasi tidak pernah mengirim UA palsu, dan
// entri yang benar-benar butuh UA khusus akan gagal sendiri saat diperiksa.
const FORGED_HEADER_RE = /^#(?:EXTVLCOPT:http-(?:referrer|referer|origin|cookie))=|^#EXTHTTP:|inputstream\.adaptive\.stream_headers/i;
const DRM_RE = /license_key=|license_type=com\.(?:widevine|playready)/i;
// Host yang sudah terbukti mati total saat diuji lewat relay (lihat
// https://free-tv-seven.vercel.app/api/relay?probe=1). Entri seperti ini tidak
// diteruskan supaya pemutar tidak menampilkan kanal yang pasti gagal.
const DEAD_UPSTREAM_RE = /^https?:\/\/(?:[\w-]+\.)*hgmtv\.com(?::\d+)?\//i;
const JUNK_RE = /^<{3,}|^#{2,}$/;

function groupOf(lines) {
  for (const line of lines) {
    const match = /^#EXTGRP:(.+)$/i.exec(line.trim());
    if (match) return match[1].trim();
  }
  return '';
}

export function filterHonestPlaylist(text = '') {
  const lines = String(text || '').split(/\r?\n/);
  const out = ['#EXTM3U'];
  let meta = [];
  let head = '';
  let kept = 0;
  let skipped = 0;

  const flush = url => {
    const blocked = meta.some(line => FORGED_HEADER_RE.test(line.trim())) || meta.some(line => DRM_RE.test(line));
    if (!url || blocked || DEAD_UPSTREAM_RE.test(url)) {
      skipped += 1;
      meta = [];
      head = '';
      return;
    }
    const group = groupOf(meta);
    const inf = /group-title=/i.test(head) || !group ? head : `${head} group-title="${group.replace(/"/g, '')}"`;
    out.push(inf, url);
    kept += 1;
    meta = [];
    head = '';
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || JUNK_RE.test(line)) continue;
    if (/^#EXTINF/i.test(line)) {
      if (head) skipped += 1;
      head = line;
      meta = [];
      continue;
    }
    if (line.startsWith('#')) {
      if (head) meta.push(line);
      continue;
    }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) continue;
    if (head) flush(line);
  }
  if (head) skipped += 1;

  const skippedReason = 'butuh Referer/User-Agent palsu, kunci DRM pihak ketiga, atau host sudah mati';
  return { playlist: `${out.join('\n')}\n`, kept, skipped, skippedReason };
}
