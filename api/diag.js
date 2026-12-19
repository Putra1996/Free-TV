// Diagnostik relay untuk host Oxygen (SCTV dkk). Mengembalikan JSON ringkas,
// bukan isi biner, supaya bisa diperiksa tanpa browser.
// GET /api/diag?url=<https URL di mm.oxygen.id / *.dens.tv>
export const config = { runtime: 'edge' };

const ALLOWED_HOST_RE = /(?:^|\.)(?:mm\.oxygen\.id|dens\.tv|workers\.dev)$/i;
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
  // Mode rantai (?chain=1): uji relay → manifest → segmen pertama, karena hanya
  // Cloudflare Worker yang bisa menjangkau host Oxygen dari jaringan apa pun.
  if (url.searchParams.get('chain') === '1') {
    const steps = [];
    const call = async (target, label) => {
      const t0 = Date.now();
      try {
        const res = await fetch(target, { headers: { accept: '*/*' }, redirect: 'follow' });
        const bytes = new Uint8Array(await res.arrayBuffer());
        const head = bytes.length ? bytes[0] : -1;
        const item = { label, status: res.status, type: res.headers.get('content-type') || '', bytes: bytes.length, firstByte: head, ms: Date.now() - t0 };
        if (/mpegurl/i.test(item.type) || /#EXTM3U/.test(new TextDecoder().decode(bytes.slice(0, 64)))) {
          item.text = new TextDecoder().decode(bytes).slice(0, 400);
        }
        steps.push(item);
        return { item, bytes };
      } catch (error) {
        steps.push({ label, status: 0, error: String(error?.message || error), ms: Date.now() - t0 });
        return { item: null, bytes: null };
      }
    };
    const base = `${parsed.origin}${parsed.pathname}`;
    const host = String(url.searchParams.get('host') || 'cdn1-reg2');
    await call(`${base}?ping=1`, 'ping');
    const manifestUrl = `https://${host}.mm.oxygen.id/hls/sctv/index.m3u8`;
    const man = await call(`${base}?url=${encodeURIComponent(manifestUrl)}`, 'manifest');
    if (man.bytes) {
      const text = new TextDecoder().decode(man.bytes);
      const seg = (text.split(/\r?\n/).find(l => l && l.trim() && !l.trim().startsWith('#')) || '').trim();
      if (seg) await call(seg.startsWith(base) ? seg : `${base}?url=${encodeURIComponent(new URL(seg, manifestUrl).href)}`, 'segment');
    }
    return new Response(JSON.stringify({ relay: base, host, steps }, null, 2), { status: 200, headers });
  }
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
