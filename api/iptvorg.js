// Kanal Indonesia dari iptv-org (repo publik) yang bisa diputar tanpa
// Referer/User-Agent palsu maupun kunci DRM pihak ketiga.
import { filterHonestPlaylist } from '../lib/playlist-honest.mjs';

export const config = { runtime: 'edge' };

const SOURCES = {
  id: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/id.m3u',
};
const UA = 'Tivora/2.4 (+https://free-tv-seven.vercel.app)';

export default async function handler(request) {
  const key = new URL(request.url).searchParams.get('src') || 'id';
  const headers = {
    'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
    'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=1800',
    'Access-Control-Allow-Origin': '*',
  };
  const target = SOURCES[key];
  if (!target) {
    return new Response('#EXTM3U\n', { status: 200, headers: { ...headers, 'X-Tivora-Error': 'src tidak dikenal' } });
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const upstream = await fetch(target, { headers: { accept: 'text/plain', 'user-agent': UA }, redirect: 'follow' });
      if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
      const { playlist, kept, skipped, skippedReason } = filterHonestPlaylist(await upstream.text());
      if (!kept) throw new Error('Tidak ada kanal yang lolos penyaringan.');
      return new Response(playlist, {
        status: 200,
        headers: { ...headers, 'X-Tivora-Channels': String(kept), 'X-Tivora-Skipped': String(skipped), 'X-Tivora-Skipped-Reason': skippedReason },
      });
    } catch (error) {
      if (attempt === 1) {
        return new Response('#EXTM3U\n', { status: 200, headers: { ...headers, 'X-Tivora-Error': String(error?.message || error) } });
      }
    }
  }
  return new Response('#EXTM3U\n', { status: 200, headers });
}
