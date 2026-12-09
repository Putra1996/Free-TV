// Endpoint kesehatan untuk deployment statis/edge (Vercel).
//
// Di server Node, /api/health sudah dilayani server.js. Build statis hanya
// menyajikan berkas, jadi tanpa berkas ini pemantau uptime menerima 404 dan
// tidak bisa membedakan "situs mati" dari "endpoint tidak ada". Balasannya
// sengaja tanpa data sensitif: cukup tanda hidup, versi, dan relay utama.
export const config = { runtime: 'edge' };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

export default function handler(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ ok: false, error: 'Method not allowed' }), {
      status: 405,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  const body = {
    ok: true,
    app: 'Tivora',
    version: '2.0.0',
    runtime: 'edge',
    relay: 'cloudflare-worker',
    time: new Date().toISOString(),
  };
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), {
    status: 200,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
