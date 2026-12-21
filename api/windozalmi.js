// Penerus playlist "INDONESIA FAV. CHANNEL (by: WINDO ZALMI)" dari pastebin
// https://pastebin.com/raw/bG4jBsYn (sumber yang sama dengan preset
// "Indonesia FAV (WINDO)"). Hanya entri yang bisa diputar jujur yang diteruskan
// dan host yang sudah terbukti mati dibuang (lihat lib/playlist-honest.mjs).
import { filterHonestPlaylist } from '../lib/playlist-honest.mjs';

export const config = { runtime: 'edge' };

const SOURCE = 'https://pastebin.com/raw/bG4jBsYn';
const UA = 'Tivora/2.4 (+https://free-tv-seven.vercel.app)';

export default async function handler() {
  const headers = {
    'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
    'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
    'Access-Control-Allow-Origin': '*',
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const upstream = await fetch(SOURCE, { headers: { accept: 'text/plain', 'user-agent': UA }, redirect: 'follow' });
      if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
      const text = await upstream.text();
      const { playlist, kept, skipped, skippedReason } = filterHonestPlaylist(text);
      if (!kept) throw new Error('Tidak ada kanal yang lolos penyaringan.');
      return new Response(playlist, {
        status: 200,
        headers: { ...headers, 'X-Tivora-Channels': String(kept), 'X-Tivora-Skipped': String(skipped), 'X-Tivora-Skipped-Reason': skippedReason },
      });
    } catch (error) {
      if (attempt === 1) {
        return new Response('#EXTM3U\n', {
          status: 200,
          headers: { ...headers, 'X-Tivora-Error': String(error?.message || error) },
        });
      }
    }
  }
  return new Response('#EXTM3U\n', { status: 200, headers });
}
