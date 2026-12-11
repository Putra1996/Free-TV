import { TVSTREAM_MATCHES_URL, buildTvstreamPlaylist } from '../lib/tvstream.mjs';

export const config = { runtime: 'edge' };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Expose-Headers': 'X-Tivora-Error, X-Tivora-Matches',
};

const EMPTY_PLAYLIST = '#EXTM3U\n# Daftar pertandingan TVStream Indonesia sedang tidak dapat diambil.\n';

function playlistResponse(body, { reason = '', matches = null } = {}) {
  const headers = Object.assign({}, CORS_HEADERS, {
    'Content-Type': 'audio/x-mpegurl; charset=utf-8',
    'Cache-Control': reason ? 'no-store' : 'public, s-maxage=60, stale-while-revalidate=180',
  });
  if (reason) headers['X-Tivora-Error'] = String(reason).slice(0, 120);
  if (matches !== null) headers['X-Tivora-Matches'] = String(matches);
  return new Response(body, { status: 200, headers });
}

// Edge runtime: jangan mengandalkan header khusus atau AbortSignal.timeout yang
// bisa berbeda antar penyedia. Semua kegagalan tetap dijawab playlist M3U valid
// supaya aplikasi tidak pernah melihat HTTP 500 dari endpoint ini.
export default async function handler(request) {
  try {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Metode tidak didukung.', { status: 405, headers: Object.assign({ Allow: 'GET, HEAD, OPTIONS' }, CORS_HEADERS) });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    let payload = null;
    let reason = '';
    try {
      const upstream = await fetch(TVSTREAM_MATCHES_URL, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (upstream.ok) payload = await upstream.json();
      else reason = `status ${upstream.status}`;
    } catch (error) {
      reason = error?.name === 'AbortError' ? 'timeout' : 'fetch gagal';
    } finally {
      clearTimeout(timer);
    }

    if (!payload) return playlistResponse(EMPTY_PLAYLIST, { reason: reason || 'kosong' });

    const matches = Array.isArray(payload?.data) ? payload.data : [];
    const body = buildTvstreamPlaylist(payload);
    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: Object.assign({}, CORS_HEADERS, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'X-Tivora-Matches': String(matches.length) }) });
    }
    return playlistResponse(body, { matches: matches.length });
  } catch (error) {
    return playlistResponse(EMPTY_PLAYLIST, { reason: error?.message || 'galat' });
  }
}
