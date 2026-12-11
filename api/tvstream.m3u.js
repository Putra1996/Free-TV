import { TVSTREAM_MATCHES_URL, buildTvstreamPlaylist } from '../lib/tvstream.mjs';

export const config = {
  runtime: 'edge',
  regions: ['sin1'],
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Expose-Headers': 'X-Tivora-Error, X-Tivora-Matches',
};

const PLAYLIST_HEADERS = {
  ...CORS_HEADERS,
  'Content-Type': 'audio/x-mpegurl; charset=utf-8',
  'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=180',
};

const EMPTY_HEADERS = {
  ...CORS_HEADERS,
  'Content-Type': 'audio/x-mpegurl; charset=utf-8',
  'Cache-Control': 'no-store',
};

const EMPTY_PLAYLIST = '#EXTM3U\n# Daftar pertandingan TVStream Indonesia sedang tidak dapat diambil.\n';

export function emptyPlaylist(reason) {
  return new Response(EMPTY_PLAYLIST, {
    status: 200,
    headers: { ...EMPTY_HEADERS, 'X-Tivora-Error': String(reason || 'unavailable').slice(0, 120) },
  });
}

export default async function handler(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Metode tidak didukung.', { status: 405, headers: { ...CORS_HEADERS, Allow: 'GET, HEAD, OPTIONS' } });
  }

  let payload;
  try {
    const upstream = await fetch(TVSTREAM_MATCHES_URL, {
      headers: {
        accept: 'application/json',
        referer: 'https://tvstreamindonesia.my.id/',
        'user-agent': 'Mozilla/5.0 (Linux; Android 13) Tivora/2.0',
      },
      // Edge runtime mendukung AbortSignal.timeout; jangan biarkan satu situs
      // lambat menahan fungsi sampai batas platform.
      signal: AbortSignal.timeout(9000),
    });
    if (!upstream.ok) return emptyPlaylist(`status ${upstream.status}`);
    payload = await upstream.json();
  } catch (error) {
    return emptyPlaylist(error?.name === 'TimeoutError' ? 'timeout' : 'fetch gagal');
  }

  const matches = Array.isArray(payload?.data) ? payload.data : [];
  const body = buildTvstreamPlaylist(payload);
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: { ...PLAYLIST_HEADERS, 'X-Tivora-Matches': String(matches.length) },
  });
}
