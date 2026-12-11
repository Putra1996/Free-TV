import { TVSTREAM_MATCHES_URL, buildTvstreamPlaylist } from '../lib/tvstream.mjs';

export const config = { runtime: 'edge' };

const CORS = { 'Access-Control-Allow-Origin': '*' };

export default async function handler() {
  try {
    const response = await fetch(TVSTREAM_MATCHES_URL, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const payload = await response.json();
    return new Response(buildTvstreamPlaylist(payload), {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'public, s-maxage=60' },
    });
  } catch (error) {
    return new Response(`#EXTM3U\n# galat: ${String(error?.message || error)}\n`, {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
