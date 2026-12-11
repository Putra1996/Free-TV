// Diagnostik: endpoint statis tanpa impor dan tanpa fetch. Kalau ini 200,
// berarti routing + runtime edge baik dan masalahnya ada di logika/impor.
export const config = { runtime: 'edge' };

export default function handler() {
  return new Response('#EXTM3U\n# static-ok\n', {
    status: 200,
    headers: { 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
  });
}
