/**
 * Tivora Personal HTTPS & IPTV Header Relay (Cloudflare Worker — Free Tier)
 *
 * Opsional: Deploy ke Cloudflare Workers gratis, lalu tempel URL worker Anda
 * di Pengaturan Tivora -> Relay HTTPS kustom (mis. https://tivora-relay.nama.workers.dev/?url=).
 *
 * Fitur:
 * - Mengirim User-Agent OTT Navigator / Geulis TV otomatis untuk playlist PHP & portal XtGem
 * - Meneruskan header Referer, Origin, User-Agent, dan Range untuk HLS (.m3u8/.ts) & MPEG-DASH (.mpd/.m4s)
 * - Menambahkan header CORS penuh agar bisa diputar langsung di GitHub Pages
 */
export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    const reqUrl = new URL(request.url);
    const target = reqUrl.searchParams.get('url');
    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response(JSON.stringify({ ok: true, service: 'Tivora HTTPS & OTT Navigator Relay' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const ua = reqUrl.searchParams.get('ua') || 'OTT Navigator/1.7.4.1 (Linux; Android 13)';
    const referer = reqUrl.searchParams.get('referer') || '';
    const origin = reqUrl.searchParams.get('origin') || '';
    const range = request.headers.get('Range') || '';

    const upstreamHeaders = new Headers({
      'User-Agent': ua,
      Accept: '*/*',
    });
    if (referer) upstreamHeaders.set('Referer', referer);
    if (origin) upstreamHeaders.set('Origin', origin);
    if (range) upstreamHeaders.set('Range', range);

    try {
      const upstream = await fetch(target, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: upstreamHeaders,
        redirect: 'follow',
      });

      const outHeaders = new Headers();
      for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
        const val = upstream.headers.get(key);
        if (val) outHeaders.set(key, val);
      }
      outHeaders.set('Access-Control-Allow-Origin', '*');
      outHeaders.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, X-Final-Url');
      if (upstream.url) outHeaders.set('X-Final-Url', upstream.url);

      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch (err) {
      return new Response(`Relay error: ${err.message}`, {
        status: 502,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }
  },
};
