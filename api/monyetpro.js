// Penerus playlist MonyetPro (baru.pw). Situsnya menolak pengambil non-browser,
// jadi permintaan dikirim dengan identitas aplikasi yang jujur (bukan UA palsu).
// ?src=<kunci> → playlist M3U · ?src=all → gabungan · ?audit=1 → ringkasan JSON.
const SOURCES = {
  vision: 'https://baru.pw/uwek.php',
  unifi: 'https://baru.pw/unikk.php',
  starhub: 'https://baru.pw/ngehub.php',
  'event-stan': 'https://baru.pw/stuni.php',
  'event-starhub': 'https://baru.pw/oger.php',
  'event-rbtv': 'https://baru.pw/rbe.php',
  'event-vision': 'https://baru.pw/ogeir.php',
};
const UA = 'Tivora/2.4 (+https://free-tv-seven.vercel.app)';

export const config = { runtime: 'edge' };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Expose-Headers': 'X-Tivora-Error, X-Tivora-Channels',
};

async function once(key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(SOURCES[key], { headers: { accept: '*/*', 'user-agent': UA }, signal: controller.signal });
    if (!response.ok) return { key, status: response.status, body: '' };
    return { key, status: response.status, body: await response.text() };
  } catch (error) {
    return { key, status: 0, error: error?.name === 'AbortError' ? 'timeout' : 'fetch gagal', body: '' };
  } finally {
    clearTimeout(timer);
  }
}

// Sumber ini sesekali menjawab 403 acak; satu percobaan ulang cukup.
async function grab(key) {
  const first = await once(key);
  if (/#EXTINF/i.test(first.body)) return first;
  return once(key);
}

// Ubah satu playlist mentah menjadi pasangan baris #EXTINF + URL yang konsisten.
function collect(body, key, suffix) {
  const lines = String(body || '').replace(/\r/g, '').split('\n').map(line => line.trim());
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^#EXTINF/i.test(line)) continue;
    const extras = [];
    let cursor = i + 1;
    while (cursor < lines.length && /^#(?:KODIPROP|EXTVLCOPT|EXTGRP):/i.test(lines[cursor])) {
      extras.push(lines[cursor]);
      cursor += 1;
    }
    const next = lines[cursor] || '';
    if (!/^https?:\/\//i.test(next)) continue;
    let info = /data-source=/i.test(line)
      ? line
      : line.replace(/#EXTINF:(-?\d+(?:\.\d+)?)/i, '#EXTINF:$1 data-source="MonyetPro"');
    if (suffix) {
      const cut = info.lastIndexOf(',');
      if (cut > 0) info = `${info.slice(0, cut)},${info.slice(cut + 1).trim()} (${suffix})`;
    }
    out.push(info, ...extras, next);
  }
  return out;
}

function describe(key, result) {
  const body = result.body || '';
  return {
    key,
    status: result.status,
    error: result.error || '',
    bytes: body.length,
    channels: (body.match(/^#EXTINF/gim) || []).length,
    isM3U: /^#EXTM3U/i.test(body.trim()),
    looksBlocked: /(?:not found|forbidden|403|404|access denied|akses ditolak)/i.test(body.slice(0, 400)),
    drmClearKey: (body.match(/#KODIPROP[^\n]*(?:clearkey|license_key)/gi) || []).length,
    hls: (body.match(/\.m3u8/gi) || []).length,
    dash: (body.match(/\.mpd/gi) || []).length,
    hosts: [...new Set((body.match(/^https?:\/\/[^/\s"']+/gim) || []).map(item => item.replace(/^https?:\/\//i, '')))].slice(0, 6),
  };
}

export default async function handler(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(request.url);
  const src = String(url.searchParams.get('src') || '').trim();
  const keys = Object.keys(SOURCES);

  try {
    if (url.searchParams.get('audit') === '1') {
      const results = await Promise.all(keys.map(grab));
      return new Response(JSON.stringify({ ua: UA, sources: results.map((result, index) => describe(keys[index], result)) }, null, 1), {
        status: 200,
        headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    if (!src || (src !== 'all' && !SOURCES[src])) {
      return new Response('#EXTM3U\n# src tidak dikenal\n', {
        status: 200,
        headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'X-Tivora-Error': 'src tidak dikenal' },
      });
    }

    const picked = src === 'all' ? keys : [src];
    const results = await Promise.all(picked.map(grab));
    const entries = [];
    const failed = [];
    results.forEach((result, index) => {
      const rows = collect(result.body, picked[index], src === 'all' ? picked[index] : '');
      if (!rows.length) failed.push(result.error || `status ${result.status}`);
      entries.push(...rows);
    });

    if (!entries.length) {
      return new Response('#EXTM3U\n# Playlist MonyetPro sedang tidak dapat diambil.\n', {
        status: 200,
        headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'no-store', 'X-Tivora-Error': failed[0] || 'kosong' },
      });
    }
    const body = `#EXTM3U\n#EXT-X-VERSION:3\n# Playlist MonyetPro (${picked.length} sumber)\n${entries.join('\n')}\n`;
    return new Response(request.method === 'HEAD' ? null : body, {
      status: 200,
      headers: {
        ...CORS,
        'Content-Type': 'audio/x-mpegurl; charset=utf-8',
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=900',
        'X-Tivora-Channels': String(entries.filter(line => /^#EXTINF/i.test(line)).length),
      },
    });
  } catch (error) {
    return new Response(`#EXTM3U\n# galat: ${String(error?.message || error)}\n`, {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'X-Tivora-Error': 'galat internal' },
    });
  }
}
