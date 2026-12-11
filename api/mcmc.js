// Penerus playlist 1TV (nonton.mcmc.my.id/playlist.m3u) supaya impor di aplikasi
// tidak bergantung pada CORS situs sumber maupun relay publik.
const SOURCE = 'https://nonton.mcmc.my.id/playlist.m3u';

export const config = { runtime: 'edge' };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Expose-Headers': 'X-Tivora-Error, X-Tivora-Channels',
};

function playlistResponse(body, headers = {}) {
  return new Response(body, {
    status: 200,
    headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', ...headers },
  });
}

export default async function handler(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    let body = '';
    let reason = '';
    try {
      const upstream = await fetch(SOURCE, { headers: { accept: 'audio/x-mpegurl, */*' }, signal: controller.signal });
      if (upstream.ok) body = await upstream.text();
      else reason = `status ${upstream.status}`;
    } catch (error) {
      reason = error?.name === 'AbortError' ? 'timeout' : 'fetch gagal';
    } finally {
      clearTimeout(timer);
    }

    if (!/#EXTINF/i.test(body)) {
      return playlistResponse('#EXTM3U\n# Playlist 1TV sedang tidak dapat diambil.\n', {
        'Cache-Control': 'no-store',
        'X-Tivora-Error': reason || 'playlist kosong',
      });
    }
    const channels = (body.match(/^#EXTINF/gim) || []).length;
    return playlistResponse(request.method === 'HEAD' ? null : body, {
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=900',
      'X-Tivora-Channels': String(channels),
    });
  } catch (error) {
    return playlistResponse(`#EXTM3U\n# galat: ${String(error?.message || error)}\n`, {
      'Cache-Control': 'no-store',
      'X-Tivora-Error': 'galat internal',
    });
  }
}
