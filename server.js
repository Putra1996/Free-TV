import express from 'express';
import compression from 'compression';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { curateCommunityEventChannels, extractRedirectUrl, findMirroredPlaylistSlug, isCommunityEventSource, isRecognizedPlaylist, parseM3U, sanitizePlaylistUrlInput, stableId, unwrapPlaylistPayload } from './lib/playlist.mjs';
import { requestPublic, readLimited, resolvePublicUrl, closeUpstreamConnections } from './lib/upstream.mjs';
import { createMediaSigner, rewriteManifest } from './lib/media-tokens.mjs';
import { createCompatibilityRouter } from './lib/compatibility.mjs';
import { unplayableHlsManifest, unplayableHlsUrl } from './lib/hls-validation.mjs';
import { GUIDE_MAX_BYTES, GUIDE_URL } from './lib/programme-guide.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const OXYGEN_ENCRYPTED_RE = /^([A-Za-z0-9+/=\r\n_-]{24,}):([A-Za-z0-9+/=\r\n_-]{16,32})$/;
const OXYGEN_KEY = Buffer.from('oxygenmultimedia', 'utf8');
const BANNED_REDIRECT_URL_RE = /\/(?:lancartech-status\/banned|status\/banned|blocked|expired)\//i;

function decryptOxygenManifestSync(rawText = '') {
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed || trimmed.startsWith('#EXTM3U')) return trimmed;
  const match = OXYGEN_ENCRYPTED_RE.exec(trimmed);
  if (!match) return rawText;
  try {
    const cipherBuf = Buffer.from(match[1].replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const ivBuf = Buffer.from(match[2].replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (ivBuf.length !== 16 || !cipherBuf.length) return rawText;
    const decipher = crypto.createDecipheriv('aes-128-cbc', OXYGEN_KEY, ivBuf);
    const decoded = Buffer.concat([decipher.update(cipherBuf), decipher.final()]).toString('utf8').replace(/^\uFEFF/, '').trim();
    return decoded.startsWith('#EXTM3U') ? decoded : rawText;
  } catch {
    return rawText;
  }
}

function compressJson(app) {
  app.use((req, res, next) => {
    const accept = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(accept)) return next();
    const originalJson = res.json.bind(res);
    res.json = payload => {
      const text = JSON.stringify(payload);
      res.setHeader('Vary', 'Accept-Encoding');
      if (text.length < 1024) return originalJson(payload);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(zlib.gzipSync(text, { level: zlib.constants.Z_BEST_SPEED }));
    };
    next();
  });
}

export function createApplication({ port = Number(process.env.PORT || 3000), signingKey, compatibility = {}, upstream = {} } = {}) {
  const fetchUpstream = upstream.requestPublic || requestPublic;
  const resolveUpstream = upstream.resolvePublicUrl || resolvePublicUrl;
  const app = express();
  const portState = { port };
  const signer = createMediaSigner(signingKey);
  const media = createCompatibilityRouter({ signer, getPort: () => portState.port, ...compatibility });
  const cache = new Map();
  const imageCache = new Map();
  const probeCache = new Map();
  const rateWindows = new Map();
  let activeStreams = 0;
  let imageBytes = 0;
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  compressJson(app);
  // Aset statis (HTML/CSS/JS/JSON katalog) dilayani tanpa kompresi oleh
  // express.static. Tanpa middleware ini, Docker/PM2 mengirim bundel 3–4 kali
  // lebih besar daripada Vercel yang sudah memakai Brotli. Rute /api/ dikecualikan
  // karena JSON-nya sudah digzip sendiri dan aliran media tidak boleh dibungkus.
  const staticCompression = compression({ threshold: 1024 });
  app.use((req, res, next) => (req.path.startsWith('/api') ? next() : staticCompression(req, res, next)));
  app.use(express.json({ limit: '12mb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST') {
      if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Permintaan lintas situs tidak diizinkan.' });
      const key = req.ip || req.socket.remoteAddress || 'unknown';
      const now = Date.now();
      const window = rateWindows.get(key) || { since: now, count: 0 };
      if (now - window.since > 60000) { window.since = now; window.count = 0; }
      window.count++;
      rateWindows.set(key, window);
      // Actual media work is separately bounded by live process slots and debounced intents.
      if (window.count > 600) { res.setHeader('Retry-After', '5'); return res.status(429).json({ error: 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.' }); }
      if (rateWindows.size > 1000) for (const [ip, value] of rateWindows) if (now - value.since > 60000) rateWindows.delete(ip);
    }
    next();
  });
  app.use('/api/compat', media);
  app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'Tivora', version: '2.0.0', transcoding: media.capabilities.transcoding }));

  function decorateChannels(channels) {
    return channels.map(channel => ({ ...channel, logoUrl: channel.logo ? signer.sign(channel.logo, {}, 'image') : '' }));
  }
  const requestController = res => {
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    return controller;
  };

  // Fixed public source only: this endpoint is not an arbitrary URL proxy.
  // The client validates the XML and checks its programme dates separately.
  app.get('/api/guide', async (_req, res) => {
    const controller = requestController(res);
    try {
      const { response } = await fetchUpstream(GUIDE_URL, { signal: controller.signal, timeoutMs: 12000 });
      const body = await readLimited(response, GUIDE_MAX_BYTES);
      if (!res.destroyed) res.type('application/xml').send(body);
    } catch {
      if (!res.destroyed) res.status(502).json({ error: 'Panduan jadwal tidak dapat dimuat.' });
    }
  });

  app.post('/api/playlist', async (req, res) => {
    const { url: rawUrl, name, fresh = false } = req.body || {};
    const url = typeof rawUrl === 'string' ? sanitizePlaylistUrlInput(rawUrl) : '';
    if (!url) return res.status(400).json({ error: 'Masukkan URL playlist.' });
    const title = typeof name === 'string' ? name.trim().slice(0, 100) : '';
    const controller = requestController(res);
    try {
      let result = cache.get(url);
      if (!result || fresh || Date.now() - result.fetchedAt > 3 * 60 * 1000) {
        let targetUrl = url;
        let content = '';
        let finalUrl = targetUrl;
        let lastError = null;
        const communityFeed = isCommunityEventSource(url);
        const mirrorSlug = !upstream.requestPublic ? findMirroredPlaylistSlug(url) : null;
        const mirrorFile = mirrorSlug ? path.join(directory, 'public', 'katalog', `${mirrorSlug}.m3u`) : '';
        if (mirrorFile && /\/(?:katalog|playlists)\/[a-z0-9-]+\.m3u$/i.test(url) && fs.existsSync(mirrorFile)) {
          content = fs.readFileSync(mirrorFile, 'utf8');
        }
        const playlistUAs = communityFeed ? ['Tivora/2.1'] : [
          'OTT Navigator/1.7.4.1 (Linux; Android 13)',
          'GeulisTV/2.0 (Linux; Android 13; ExoPlayerLib/2.19.1)',
          'ExoPlayerLib/2.19.1 (Linux; Android 13) BoneTV/3.0',
          'Tivora/2.1 (OTT Navigator/1.7.4.1; GeulisTV; Linux; Android 13)',
          'Dalvik/2.1.0 (Linux; U; Android 13; OTT Navigator Build/TP1A.220624.014)',
          'TiviMate/5.1.0 (Android 13)',
          'Televizo/1.9.9 (Linux; Android 13)',
          'VLC/3.0.20 LibVLC/3.0.20',
          'Lavf/60.16.100',
          'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        ];
        for (let hop = 0; !content && hop < 3; hop++) {
          let hopText = null;
          let fallbackText = null;
          for (const ua of playlistUAs) {
            try {
              const upstreamRes = await fetchUpstream(targetUrl, { headers: { 'user-agent': ua }, signal: controller.signal, allowRedirects: !communityFeed });
              if (communityFeed && !isCommunityEventSource(upstreamRes.finalUrl)) {
                upstreamRes.response.destroy();
                throw new Error('Sumber acara komunitas mengalihkan ke alamat yang tidak dikenal.');
              }
              const rawText = (await readLimited(upstreamRes.response)).toString('utf8');
              const unwrapped = unwrapPlaylistPayload(rawText);
              finalUrl = upstreamRes.finalUrl;
              if (fallbackText === null) fallbackText = unwrapped;
              if (isRecognizedPlaylist(unwrapped) || extractRedirectUrl(unwrapped, finalUrl)) {
                hopText = unwrapped;
                lastError = null;
                break;
              }
            } catch (err) {
              lastError = err;
              if (controller.signal.aborted || !err.upstreamStatus) break;
            }
          }
          if (hopText === null) hopText = fallbackText;
          if (hopText === null) {
            if (mirrorFile && fs.existsSync(mirrorFile)) {
              content = fs.readFileSync(mirrorFile, 'utf8');
              break;
            }
            throw lastError || new Error('Sumber playlist tidak dapat diakses.');
          }
          const redirected = extractRedirectUrl(hopText, finalUrl);
          if (redirected && redirected !== targetUrl) {
            if (communityFeed) throw new Error('Sumber acara komunitas mengalihkan ke alamat yang tidak dikenal.');
            targetUrl = redirected;
            continue;
          }
          content = hopText;
          break;
        }
        if (!isRecognizedPlaylist(content) && mirrorFile && fs.existsSync(mirrorFile)) {
          content = fs.readFileSync(mirrorFile, 'utf8');
        }
        let parsed = parseM3U(content, { baseUrl: finalUrl, title: title || 'Siaran langsung' });
        if (communityFeed) {
          const channels = curateCommunityEventChannels(parsed.channels);
          parsed = { ...parsed, channels, skipped: parsed.skipped + parsed.channels.length - channels.length };
        }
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
    const { url, headers, streamKind } = req.body || {};
    if (typeof url !== 'string') return res.status(400).json({ error: 'Alamat channel tidak tersedia.' });
    try {
      const { url: parsed } = await resolveUpstream(url);
      if (res.destroyed) return;
      const kind = streamKind === 'dash' || /\.mpd$/i.test(parsed.pathname)
        ? 'dash'
        : /\.(mp4|webm|ogg|ogv)$/i.test(parsed.pathname)
          ? 'native'
          : /\.(ts|mpegts|flv)$/i.test(parsed.pathname)
            ? 'mpegts'
            : 'hls';
      res.json({
        streamUrl: kind === 'dash' ? url : signer.sign(url, headers),
        ...(kind === 'dash' ? { dashProxy: signer.sign(url, headers, 'dash') } : {}),
        kind,
        expiresIn: 12 * 60 * 60,
        capabilities: media.capabilities,
      });
    } catch (error) { if (!res.destroyed) res.status(422).json({ error: friendlyError(error) }); }
  });

  app.post('/api/play/prewarm', async (req, res) => {
    const urls = Array.isArray(req.body?.urls) ? req.body.urls.filter(item => typeof item === 'string').slice(0, 12) : [];
    const settled = await Promise.allSettled(urls.map(item => resolveUpstream(item)));
    if (!res.destroyed) res.json({ ok: true, warmed: settled.filter(item => item.status === 'fulfilled').length });
  });

  function extractFirstVariantUrl(manifestText, baseUrl) {
    const lines = manifestText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim().startsWith('#EXT-X-STREAM-INF:')) {
        for (let j = i + 1; j < lines.length; j++) {
          const candidate = lines[j].trim();
          if (!candidate) continue;
          if (candidate.startsWith('#')) break;
          try { return new URL(candidate, baseUrl).href; } catch { return null; }
        }
      }
    }
    return null;
  }

  async function probeSingleStream(item, signal) {
    const url = typeof item?.url === 'string' ? item.url.trim() : '';
    if (!url || unplayableHlsUrl(url)) return { status: 'offline', networkBlocked: false };
    const cacheKey = `${url}|${item?.headers?.['user-agent'] || ''}|${item?.headers?.referer || ''}`;
    const cached = probeCache.get(cacheKey);
    if (cached && !item?.fresh && Date.now() - cached.at < 3 * 60 * 1000) {
      return { status: cached.status, networkBlocked: Boolean(cached.networkBlocked) };
    }
    let status = 'offline';
    let networkBlocked = false;
    try {
      const headers = item?.headers && typeof item.headers === 'object' ? item.headers : {};
      let upstreamRes;
      try {
        upstreamRes = await fetchUpstream(url, { headers, signal, timeoutMs: 4500 });
      } catch (err) {
        if ([401, 403].includes(err.upstreamStatus) && !headers['user-agent'] && !signal?.aborted) {
          upstreamRes = await fetchUpstream(url, {
            headers: { ...headers, 'user-agent': 'ExoPlayerLib/2.19.1 (Linux; Android 13) BoneTV/3.0' },
            signal,
            timeoutMs: 4500,
          });
        } else {
          throw err;
        }
      }
      const { response, finalUrl } = upstreamRes;
      if (BANNED_REDIRECT_URL_RE.test(finalUrl || url) || unplayableHlsUrl(finalUrl || url)) {
        response.destroy();
        status = 'offline';
      } else {
        const peek = await peekResponse(response);
        const prefix = peek.toString('utf8', 0, 1024).replace(/^﻿/, '').trimStart();
        const contentType = String(response.headers['content-type'] || '').toLowerCase();
        const looksHlsUrl = /\.m3u8(?:\?|$)/i.test(finalUrl || '') || /\.m3u8(?:\?|$)/i.test(url);
        if (prefix.startsWith('#EXTM3U') || /mpegurl/.test(contentType) || looksHlsUrl) {
          // A bumper or DRM marker can appear after the first chunk; inspect the
          // complete, bounded manifest rather than only the sniffed prefix.
          const rawFullText = (await readLimited(response, 256 * 1024)).toString('utf8');
          response.destroy();
          const fullText = decryptOxygenManifestSync(rawFullText).replace(/^\uFEFF/, '').trimStart();
          if (unplayableHlsManifest(fullText, finalUrl || url)) {
            status = 'offline';
          } else if (fullText.startsWith('#EXTM3U') && /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(fullText)) {
            status = 'online';
          } else if (fullText.startsWith('#EXTM3U')) {
            const variantUrl = extractFirstVariantUrl(fullText, finalUrl || url);
            if (variantUrl && !unplayableHlsUrl(variantUrl) && !BANNED_REDIRECT_URL_RE.test(variantUrl)) {
              const childRes = await fetchUpstream(variantUrl, { headers, signal, timeoutMs: 4500 });
              const childRaw = (await readLimited(childRes.response, 256 * 1024)).toString('utf8');
              childRes.response.destroy();
              const childText = decryptOxygenManifestSync(childRaw).replace(/^\uFEFF/, '').trimStart();
              const childUrl = childRes.finalUrl || variantUrl;
              if (
                !BANNED_REDIRECT_URL_RE.test(childUrl)
                && childText.startsWith('#EXTM3U')
                && !unplayableHlsManifest(childText, childUrl)
                && /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF/i.test(childText)
              ) {
                status = 'online';
              }
            }
          }
        } else if (/dash\+xml/.test(contentType) || /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(prefix)) {
          response.destroy();
          status = 'online';
        } else {
          response.destroy();
          const isErrorText = looksHlsUrl || /^\s*[<[{]/.test(prefix) || /text\/(html|plain)|application\/json/.test(contentType);
          const isBinaryMedia = /^(video\/|audio\/|application\/(octet-stream|mp4))/.test(contentType) || peek[0] === 0x47;
          if (peek.length > 0 && !isErrorText && isBinaryMedia) status = 'online';
        }
      }
    } catch (err) {
      status = 'offline';
      networkBlocked = !err?.upstreamStatus || err.upstreamStatus === 403;
    }
    if (probeCache.size >= 2000) probeCache.delete(probeCache.keys().next().value);
    probeCache.set(cacheKey, { status, networkBlocked, at: Date.now() });
    return { status, networkBlocked };
  }

  app.post('/api/probe', async (req, res) => {
    const list = Array.isArray(req.body?.channels) ? req.body.channels.slice(0, 24) : [];
    if (!list.length) return res.json({ ok: true, results: {}, networkBlockedIds: [] });
    const controller = requestController(res);
    const probed = (await Promise.all(list.map(async item => {
      const id = typeof item?.id === 'string' ? item.id.slice(0, 120) : '';
      if (!id) return null;
      const outcome = await probeSingleStream(item, controller.signal);
      return { id, ...outcome };
    }))).filter(Boolean);
    const results = Object.fromEntries(probed.map(p => [p.id, p.status]));
    const networkBlockedIds = probed.filter(p => p.status === 'offline' && p.networkBlocked).map(p => p.id);
    if (!res.destroyed) res.json({ ok: true, results, networkBlockedIds });
  });

  app.get('/api/stream', async (req, res) => {
    if (activeStreams >= 48) return res.status(503).json({ error: 'Pemutar sedang sibuk. Coba kembali sebentar lagi.' });
    const controller = requestController(res);
    activeStreams++;
    try {
      const resource = signer.verify(req.query, 'stream');
      const urlIssue = unplayableHlsUrl(resource.url);
      if (urlIssue) return res.status(422).json({ error: urlIssue.message, code: urlIssue.code });
      let upstreamResult;
      try {
        upstreamResult = await fetchUpstream(resource.url, { headers: resource.headers, range: req.headers.range, signal: controller.signal });
      } catch (err) {
        if ([401, 403].includes(err.upstreamStatus) && !resource.headers?.['user-agent'] && !controller.signal.aborted) {
          upstreamResult = await fetchUpstream(resource.url, { headers: { ...resource.headers, 'user-agent': 'VLC/3.0.20 LibVLC/3.0.20' }, range: req.headers.range, signal: controller.signal });
        } else {
          throw err;
        }
      }
      const { response, finalUrl } = upstreamResult;
      const resolvedUrl = finalUrl || resource.url;
      const redirectedIssue = unplayableHlsUrl(resolvedUrl);
      if (redirectedIssue) {
        response.destroy();
        return res.status(422).json({ error: redirectedIssue.message, code: redirectedIssue.code });
      }
      const peek = await peekResponse(response);
      const prefix = peek.toString('utf8', 0, 240).replace(/^﻿/, '').trimStart();
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      const looksHlsUrl = /\.m3u8(?:\?|$)/i.test(resolvedUrl);
      if (prefix.startsWith('#EXTM3U') || /mpegurl/.test(contentType) || (looksHlsUrl && !/^<\?xml|^<MPD[\s>]/i.test(prefix))) {
        const rawContent = (await readLimited(response, 4 * 1024 * 1024)).toString('utf8');
        const content = decryptOxygenManifestSync(rawContent);
        if (!content.trimStart().startsWith('#EXTM3U')) {
          throw new Error('Sumber tidak mengembalikan manifest HLS yang valid.');
        }
        const issue = unplayableHlsManifest(content, resolvedUrl);
        if (issue) return res.status(422).json({ error: issue.message, code: issue.code });
        if (!res.destroyed) res.type('application/vnd.apple.mpegurl').send(rewriteManifest(content, resolvedUrl, resource.headers, signer.sign));
      } else if (/dash\+xml/.test(contentType) || /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(prefix)) {
        const content = (await readLimited(response, 4 * 1024 * 1024)).toString('utf8');
        if (!res.destroyed) res.type('application/dash+xml').send(content);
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

  app.get('/api/dash', async (req, res) => {
    if (activeStreams >= 64) return res.status(503).json({ error: 'Pemutar sedang sibuk. Coba kembali sebentar lagi.' });
    const controller = requestController(res);
    activeStreams++;
    try {
      const resource = signer.verify(req.query, 'dash');
      const rawTarget = typeof req.query.target === 'string' && req.query.target.trim() ? req.query.target.trim() : resource.url;
      let targetUrl;
      try {
        const parsedTarget = new URL(rawTarget);
        const parsedRoot = new URL(resource.url);
        if (!['http:', 'https:'].includes(parsedTarget.protocol) || parsedTarget.username || parsedTarget.password) {
          throw new Error('Protokol segmen DASH tidak didukung.');
        }
        const sameHostOrDomain = parsedTarget.hostname === parsedRoot.hostname
          || parsedTarget.hostname.split('.').slice(-2).join('.') === parsedRoot.hostname.split('.').slice(-2).join('.');
        const looksLikeDashMedia = /\.(?:mpd|m4s|mp4|cmf[va]|dash|aac|mp3|vtt|ttml)(?:$|\?)|\/(?:dash|mediampd|mpd|live\/eds|out\/v1)\//i.test(`${parsedTarget.pathname}${parsedTarget.search}`);
        if (parsedTarget.href !== parsedRoot.href && !sameHostOrDomain && !looksLikeDashMedia) {
          throw new Error('Target segmen DASH di luar cakupan manifest.');
        }
        targetUrl = parsedTarget.href;
      } catch (targetErr) {
        return res.status(400).json({ error: targetErr.message || 'Target segmen DASH tidak valid.' });
      }

      let upstreamResult;
      try {
        upstreamResult = await fetchUpstream(targetUrl, { headers: resource.headers, range: req.headers.range, signal: controller.signal });
      } catch (err) {
        if ([401, 403].includes(err.upstreamStatus) && !resource.headers?.['user-agent'] && !controller.signal.aborted) {
          upstreamResult = await fetchUpstream(targetUrl, {
            headers: { ...resource.headers, 'user-agent': 'ExoPlayerLib/2.19.1 (Linux; Android 13) BoneTV/3.0' },
            range: req.headers.range,
            signal: controller.signal,
          });
        } else {
          throw err;
        }
      }

      const { response, finalUrl } = upstreamResult;
      const peek = await peekResponse(response);
      const prefix = peek.toString('utf8', 0, 240).replace(/^﻿/, '').trimStart();
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      res.setHeader('X-Final-Url', finalUrl);

      if (/dash\+xml/.test(contentType) || /^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(prefix)) {
        const content = (await readLimited(response, 4 * 1024 * 1024)).toString('utf8');
        if (!res.destroyed) res.type('application/dash+xml').send(content);
      } else {
        if (!peek.length || /^<!doctype\s+html|^<html[\s>]/i.test(prefix) || /text\/html/.test(contentType)) {
          response.destroy();
          throw new Error('Sumber DASH mengirim halaman web atau respons kosong, bukan segmen video.');
        }
        const safeType = /^(video\/|audio\/|application\/(octet-stream|mp4|ttml\+xml)|text\/vtt)/.test(contentType)
          ? contentType
          : 'application/octet-stream';
        res.status(response.statusCode);
        res.setHeader('Content-Type', safeType);
        for (const header of ['content-length', 'content-range', 'accept-ranges']) {
          if (response.headers[header]) res.setHeader(header, response.headers[header]);
        }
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
      const cached = imageCache.get(resource.url);
      if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
        imageCache.delete(resource.url);
        imageCache.set(resource.url, cached);
        return res.set('Cache-Control', 'private, max-age=3600').type(cached.contentType).send(cached.buffer);
      }
      if (cached) { imageCache.delete(resource.url); imageBytes -= cached.buffer.length; }
      const { response } = await requestPublic(resource.url, { signal: controller.signal });
      const contentType = String(response.headers['content-type'] || '');
      if (!/^image\/(png|jpeg|webp|gif|avif|x-icon)(;|$)/i.test(contentType)) { response.destroy(); return res.status(415).end(); }
      const buffer = await readLimited(response, 2 * 1024 * 1024);
      if (buffer.length <= 512 * 1024) {
        while ((imageCache.size >= 150 || imageBytes + buffer.length > 16 * 1024 * 1024) && imageCache.size > 0) {
          const oldestKey = imageCache.keys().next().value;
          const oldest = imageCache.get(oldestKey);
          imageCache.delete(oldestKey);
          imageBytes -= oldest.buffer.length;
        }
        imageCache.set(resource.url, { buffer, contentType, at: Date.now() });
        imageBytes += buffer.length;
      }
      if (!res.destroyed) res.set('Cache-Control', 'private, max-age=3600').type(contentType).send(buffer);
    } catch { if (!res.destroyed) res.status(404).end(); }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ error: error.type === 'entity.too.large' ? 'File terlalu besar. Batas ukuran playlist adalah 8 MB.' : 'Permintaan tidak dapat diproses.' });
  });
  return { app, signer, pool: media.pool, setPort: nextPort => { portState.port = Number(nextPort) || portState.port; }, close: () => media.dispose() };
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

// Melayani hasil build (dist/) untuk mode produksi maupun cadangan saat Vite
// tidak tersedia. Dipisah agar bisa diuji tanpa menjalankan proses penuh.
export function attachStaticServing(app, rootDirectory = directory) {
  const dist = path.join(rootDirectory, 'dist');
  const distIndex = path.join(dist, 'index.html');
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use('/fonts', express.static(path.join(dist, 'fonts'), { immutable: true, maxAge: '30d' }));
  app.use('/images', express.static(path.join(dist, 'images'), { maxAge: '7d' }));
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  app.get('/{*splat}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(distIndex));
  return app;
}

async function start() {
  const port = Number(process.env.PORT || 3000);
  const service = createApplication({ port });
  const server = http.createServer(service.app);
  const distIndex = path.join(directory, 'dist/index.html');
  let vite;
  const serveBuilt = () => attachStaticServing(service.app, directory);
  if (process.env.NODE_ENV === 'production') {
    if (!fs.existsSync(distIndex)) {
      throw new Error('Folder dist/ belum tersedia. Jalankan "npm run build" terlebih dahulu sebelum menjalankan server produksi.');
    }
    serveBuilt();
  } else {
    try {
      const { createServer } = await import('vite');
      vite = await createServer({ root: directory, server: { middlewareMode: true, allowedHosts: true, cors: true, ws: { server } }, appType: 'spa' });
      service.app.use(vite.middlewares);
    } catch (error) {
      if (fs.existsSync(distIndex)) serveBuilt();
      else throw error;
    }
  }
  server.listen(port, '0.0.0.0', () => {
    const actualPort = server.address()?.port || port;
    service.setPort(actualPort);
    console.log(`Tivora ready on http://0.0.0.0:${actualPort}`);
  });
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
