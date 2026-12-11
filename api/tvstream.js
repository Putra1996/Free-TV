import { TVSTREAM_MATCHES_URL, buildTvstreamPlaylist } from '../lib/tvstream.mjs';

export const config = { runtime: 'edge' };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Expose-Headers': 'X-Tivora-Error, X-Tivora-Matches',
};

// Endpoint ini menyajikan playlist M3U live event dari tvstreamindonesia.my.id.
// Semua kegagalan tetap dijawab playlist M3U valid (200) supaya aplikasi tidak
// pernah menerima error HTTP dari sumber ini.
export default async function handler(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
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

    if (!payload) {
      return new Response('#EXTM3U\n# Jadwal live event sedang tidak dapat diambil.\n', {
        status: 200,
        headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'no-store', 'X-Tivora-Error': reason || 'kosong' },
      });
    }
    const matches = Array.isArray(payload?.data) ? payload.data.length : 0;
    return new Response(request.method === 'HEAD' ? null : buildTvstreamPlaylist(payload), {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=180', 'X-Tivora-Matches': String(matches) },
    });
  } catch (error) {
    return new Response(`#EXTM3U\n# galat: ${String(error?.message || error)}\n`, {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
