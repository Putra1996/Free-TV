// Diagnostik relay untuk host Oxygen (SCTV dkk). Mengembalikan JSON ringkas,
// bukan isi biner, supaya bisa diperiksa tanpa browser.
// GET /api/diag?url=<https URL di mm.oxygen.id / *.dens.tv>
export const config = { runtime: 'edge' };

const ALLOWED_HOST_RE = /(?:^|\.)(?:mm\.oxygen\.id|dens\.tv)$/i;
const UA = 'Mozilla/5.0 (Linux; Android 13) Tivora/2.4';

export default async function handler(request) {
  const url = new URL(request.url);
  const target = String(url.searchParams.get('url') || '').trim();
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  let parsed;
  try { parsed = new URL(target); } catch { return new Response(JSON.stringify({ error: 'url tidak valid' }), { status: 400, headers }); }
  if (parsed.protocol !== 'https:' || !ALLOWED_HOST_RE.test(parsed.hostname)) {
    return new Response(JSON.stringify({ error: 'host tidak diizinkan' }), { status: 403, headers });
  }
  const started = Date.now();
  try {
    const upstream = await fetch(parsed.href, { headers: { accept: '*/*', 'user-agent': UA }, redirect: 'follow' });
    const buffer = new Uint8Array(await upstream.arrayBuffer());
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', buffer));
    const digest = [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 12);
    return new Response(JSON.stringify({
      url: parsed.href,
      status: upstream.status,
      contentType: upstream.headers.get('content-type') || '',
      bytes: buffer.length,
      ms: Date.now() - started,
      sha1: digest,
      head: new TextDecoder().decode(buffer.slice(0, 48)).replace(/[^\x20-\x7e]/g, '.'),
    }), { status: 200, headers });
  } catch (error) {
    return new Response(JSON.stringify({ url: parsed.href, status: 0, ms: Date.now() - started, error: String(error?.message || error) }), { status: 200, headers });
  }
}
