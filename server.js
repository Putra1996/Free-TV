import express from 'express';
import http from 'node:http';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseM3U, stableId } from './lib/playlist.mjs';
import { requestPublic, readLimited, resolvePublicUrl, closeUpstreamConnections } from './lib/upstream.mjs';
import { createMediaSigner, rewriteManifest } from './lib/media-tokens.mjs';
import { createCompatibilityRouter } from './lib/compatibility.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));

export function createApplication({ port = Number(process.env.PORT || 3000), signingKey, compatibility = {} } = {}) {
  const app = express();
  const signer = createMediaSigner(signingKey);
  const media = createCompatibilityRouter({ signer, port, ...compatibility });
  const cache = new Map();
  const rateWindows = new Map();
  let activeStreams = 0;
  app.disable('x-powered-by');
  app.use(express.json({ limit: '12mb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST') {
      if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Permintaan lintas situs tidak diizinkan.' });
      const key = req.socket.remoteAddress;
      const now = Date.now();
      const window = rateWindows.get(key) || { since: now, count: 0 };
      if (now - window.since > 60000) { window.since = now; window.count = 0; }
      window.count++;
      rateWindows.set(key, window);
      // Actual media work is separately bounded by live process slots and debounced intents.
      if (window.count > 240) { res.setHeader('Retry-After', '5'); return res.status(429).json({ error: 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.' }); }
      if (rateWindows.size > 1000) for (const [ip, value] of rateWindows) if (now - value.since > 60000) rateWindows.delete(ip);
    }
    next();
  });
  app.use('/api/compat', media);
  app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'Tivora', version: '2.0.0' }));

  function decorateChannels(channels) {
    return channels.map(channel => ({ ...channel, logoUrl: channel.logo ? signer.sign(channel.logo, {}, 'image') : '' }));
  }
  const requestController = res => {
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    return controller;
  };

  app.post('/api/playlist', async (req, res) => {
    const { url, name, fresh = false } = req.body || {};
    if (typeof url !== 'string') return res.status(400).json({ error: 'Masukkan URL playlist.' });
    const title = typeof name === 'string' ? name.trim().slice(0, 100) : '';
    const controller = requestController(res);
    try {
      let result = cache.get(url);
      if (!result || fresh || Date.now() - result.fetchedAt > 3 * 60 * 1000) {
        const { response, finalUrl } = await requestPublic(url, { signal: controller.signal });
        const content = (await readLimited(response)).toString('utf8');
        const parsed = parseM3U(content, { baseUrl: finalUrl, title: title || 'Siaran langsung' });
        result = { ...parsed, fetchedAt: Date.now() };
        if (cache.size >= 10) cache.delete(cache.keys().next().value);
        cache.set(url, result);
      }
      if (!res.destroyed) res.json({ id: `pl-${stableId(url)}`, name: title || new URL(url).hostname, url, channels: decorateChannels(result.channels), skipped: result.skipped, updatedAt: result.fetchedAt, type: 'url', enabled: true });
    } catch (error) {
      if (!res.destroyed) res.status(error.upstreamStatus === 404 ? 404 : 422).json({ error: friendlyError(error), status: error.upstreamStatus || null });
    }
  });

  app.post('/api/playlist/file', (req, res) => {
    const { content, name, filename } = req.body || {};
    if (typeof content !== 'string' || Buffer.byteLength(content) > 8 * 1024 * 1024) return res.status(400).json({ error: 'Pilih file M3U/M3U8 berukuran maksimal 8 MB.' });
    try {
      const parsed = parseM3U(content);
      res.json({ id: `pl-${stableId(content)}`, name: String(name || filename || 'Playlist lokal').slice(0, 100), filename: String(filename || 'playlist.m3u').slice(0, 200), url: '', type: 'file', channels: decorateChannels(parsed.channels), skipped: parsed.skipped, updatedAt: Date.now(), enabled: true });
    } catch (error) { res.status(422).json({ error: error.message }); }
  });

  app.post('/api/play', async (req, res) => {
    const { url, headers } = req.body || {};
    if (typeof url !== 'string') return res.status(400).json({ error: 'Alamat channel tidak tersedia.' });
    try {
      const { url: parsed } = await resolvePublicUrl(url);
      if (res.destroyed) return;
      const kind = /\.(mp4|webm|ogg|ogv)$/i.test(parsed.pathname) ? 'native' : /\.(ts|mpegts|flv)$/i.test(parsed.pathname) ? 'mpegts' : 'hls';
      res.json({ streamUrl: signer.sign(url, headers), kind, expiresIn: 12 * 60 * 60, capabilities: media.capabilities });
    } catch (error) { if (!res.destroyed) res.status(422).json({ error: friendlyError(error) }); }
  });

  app.get('/api/stream', async (req, res) => {
    if (activeStreams >= 48) return res.status(503).json({ error: 'Pemutar sedang sibuk. Coba kembali sebentar lagi.' });
    const controller = requestController(res);
    activeStreams++;
    try {
      const resource = signer.verify(req.query, 'stream');
      const { response, finalUrl } = await requestPublic(resource.url, { headers: resource.headers, range: req.headers.range, signal: controller.signal });
      const peek = await peekResponse(response);
      const prefix = peek.toString('utf8', 0, 200).replace(/^﻿/, '').trimStart();
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      if (prefix.startsWith('#EXTM3U') || /mpegurl/.test(contentType)) {
        const content = (await readLimited(response, 4 * 1024 * 1024)).toString('utf8');
        if (!res.destroyed) res.type('application/vnd.apple.mpegurl').send(rewriteManifest(content, finalUrl, resource.headers, signer.sign));
      } else {
        if (!peek.length || /^\s*</.test(prefix) || /text\/html|application\/json/.test(contentType)) { response.destroy(); throw new Error('Sumber mengirim halaman web atau respons kosong, bukan siaran video.'); }
        const safeType = /^(video\/|audio\/|application\/(octet-stream|mp4))/.test(contentType) ? contentType : 'application/octet-stream';
        res.status(response.statusCode);
        res.setHeader('Content-Type', safeType);
        for (const header of ['content-length', 'content-range', 'accept-ranges']) if (response.headers[header]) res.setHeader(header, response.headers[header]);
        await pipeline(response, res);
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        const status = [401, 403, 404, 410, 429, 503].includes(error.upstreamStatus) ? error.upstreamStatus : 502;
        res.status(status).json({ error: friendlyError(error), upstreamStatus: error.upstreamStatus || null });
      } else if (!res.destroyed) res.destroy();
    } finally { activeStreams--; }
  });

  app.get('/api/image', async (req, res) => {
    const controller = requestController(res);
    try {
      const resource = signer.verify(req.query, 'image');
      const { response } = await requestPublic(resource.url, { signal: controller.signal });
      const contentType = String(response.headers['content-type'] || '');
      if (!/^image\/(png|jpeg|webp|gif|avif|x-icon)(;|$)/i.test(contentType)) { response.destroy(); return res.status(415).end(); }
      const buffer = await readLimited(response, 2 * 1024 * 1024);
      if (!res.destroyed) res.set('Cache-Control', 'private, max-age=3600').type(contentType).send(buffer);
    } catch { if (!res.destroyed) res.status(404).end(); }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ error: error.type === 'entity.too.large' ? 'File terlalu besar. Batas ukuran playlist adalah 8 MB.' : 'Permintaan tidak dapat diproses.' });
  });
  return { app, signer, pool: media.pool, close: () => media.dispose() };
}

async function peekResponse(response) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { response.off('data', onData); response.off('end', onEnd); response.off('error', onError); };
    const onData = chunk => { response.pause(); cleanup(); response.unshift(chunk); resolve(chunk); };
    const onEnd = () => { cleanup(); resolve(Buffer.alloc(0)); };
    const onError = error => { cleanup(); reject(error); };
    response.once('data', onData); response.once('end', onEnd); response.once('error', onError);
  });
}

function friendlyError(error) {
  if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') return 'Domain sumber tidak ditemukan. Periksa kembali alamat playlist.';
  if (['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ETIMEDOUT'].includes(error.code)) return 'Server sumber belum dapat dihubungi. Coba lagi nanti atau gunakan playlist lain.';
  if (error.name === 'AbortError') return 'Permintaan dibatalkan.';
  return error.message || 'Sumber tidak dapat diakses. Coba lagi nanti.';
}

async function start() {
  const port = Number(process.env.PORT || 3000);
  const service = createApplication({ port });
  const server = http.createServer(service.app);
  let vite;
  if (process.env.NODE_ENV === 'production') {
    service.app.use(express.static(path.join(directory, 'dist')));
    service.app.get('/{*splat}', (_req, res) => res.sendFile(path.join(directory, 'dist/index.html')));
  } else {
    const { createServer } = await import('vite');
    vite = await createServer({ root: directory, server: { middlewareMode: true, allowedHosts: true, ws: { server } }, appType: 'spa' });
    service.app.use(vite.middlewares);
  }
  server.listen(port, '0.0.0.0', () => console.log(`Tivora ready on http://0.0.0.0:${port}`));
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await service.close();
    closeUpstreamConnections();
    await vite?.close();
    server.closeAllConnections();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start().catch(error => { console.error(error.message); process.exit(1); });
