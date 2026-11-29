import express from 'express';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { SessionPool } from './session-pool.mjs';
import { createTranscoder, resolveFfmpegBinary } from './transcoder.mjs';
import { conversionHeight, normalizeQuality } from './streaming.mjs';

export function validatedProxyUrl(value, port = Number(process.env.PORT || 3000)) {
  if (typeof value !== 'string' || !value.startsWith('/api/stream?') || value.length > 24000) throw new Error('Sesi sumber tidak valid. Buka kembali channel.');
  const origin = `http://127.0.0.1:${port}`;
  const parsed = new URL(value, origin);
  if (parsed.origin !== origin || parsed.pathname !== '/api/stream' || !parsed.searchParams.has('token') || !parsed.searchParams.has('signature')) throw new Error('Sesi sumber tidak valid.');
  return parsed.href;
}

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{24,80}$/.test(value);

export function createCompatibilityRouter({ signer, port = Number(process.env.PORT || 3000), getPort, create = createTranscoder, capacity = Number(process.env.MAX_TRANSCODE_SESSIONS || 3), computeBudget = Number(process.env.TRANSCODE_CPU_BUDGET || Math.min(8, availableParallelism())), maxHeight = Number(process.env.MAX_TRANSCODE_HEIGHT || 1080), warmTtl = Number(process.env.WARM_SESSION_MS ?? 25000) } = {}) {
  const resolvePort = typeof getPort === 'function' ? getPort : () => port;
  const router = express.Router();
  const budget = Math.max(1, Math.min(16, Number(computeBudget) || 2));
  const cpuHeight = budget >= 4 ? 2160 : budget >= 3 ? 1440 : budget >= 2 ? 1080 : 720;
  const limit = Math.min(cpuHeight, [480, 720, 1080, 1440, 2160].includes(maxHeight) ? maxHeight : 1080);
  const pool = new SessionPool({ create, capacity, computeBudget: budget, warmTtl: Number.isFinite(warmTtl) ? Math.min(30000, Math.max(0, warmTtl)) : 25000 });
  const ffmpegBinary = resolveFfmpegBinary();
  const hasFfmpeg = create !== createTranscoder || spawnSync(ffmpegBinary, ['-version'], { stdio: 'ignore', timeout: 2500 }).status === 0;
  const capabilities = {
    maxTranscodeHeight: limit, maxSessions: pool.capacity, cpuBudget: pool.computeBudget, warmSeconds: pool.warmTtl / 1000,
    transcoding: hasFfmpeg,
  };
  router.use(express.json({ limit: '64kb' }));
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'POST' && req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Permintaan lintas situs tidak diizinkan.' });
    next();
  });
  router.get('/capabilities', (_req, res) => res.json(capabilities));

  router.post('/acquire', async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    const { ownerId, requestId, generation, streamUrl } = req.body || {};
    try {
      const input = validatedProxyUrl(streamUrl, resolvePort());
      if (!validId(ownerId) || !validId(requestId) || !Number.isSafeInteger(generation) || generation < 1) throw new Error('Identitas sesi pemutar tidak valid.');
      const tokenUrl = new URL(input);
      if (!signer) throw new Error('Penandatangan media tidak tersedia.');
      const source = signer.verify(Object.fromEntries(tokenUrl.searchParams), 'stream');
      if (!capabilities.transcoding) throw new Error('FFmpeg belum terpasang. Mode kompatibel memerlukan FFmpeg.');
      const mode = req.body.mode === 'audio' ? 'audio' : 'full';
      const quality = normalizeQuality(req.body.quality);
      const outputHeight = mode === 'full' ? conversionHeight(quality, limit) : 0;
      const kind = ['hls', 'native', 'mpegts'].includes(req.body.kind) ? req.body.kind : 'hls';
      const isLive = req.body.isLive !== false;
      const key = JSON.stringify([signer.fingerprint(source.url, source.headers), mode, outputHeight, kind, isLive]);
      const result = await pool.acquire({ ownerId, requestId, generation, key, data: { input, mode, maxHeight: outputHeight, kind, isLive } }, controller.signal);
      if (controller.signal.aborted || res.destroyed) { await pool.release(ownerId, requestId, false); return; }
      res.json({
        id: result.id, requestId, streamUrl: `/api/compat/${result.id}/index.m3u8`, mode,
        maxHeight: outputHeight, serverLimit: limit, reused: result.reused,
        diagnostics: result.diagnostics,
      });
    } catch (error) {
      if (!res.destroyed) {
        if (error.status === 503) res.setHeader('Retry-After', '2');
        res.status(error.name === 'AbortError' ? 409 : error.status || 422).json({ error: error.message, code: error.code || null });
      }
    }
  });

  router.post('/release', async (req, res) => {
    const { ownerId, requestId, warm = true } = req.body || {};
    if (!validId(ownerId) || !validId(requestId)) return res.status(422).json({ error: 'Sesi tidak valid.' });
    await pool.release(ownerId, requestId, warm !== false);
    res.json({ ok: true });
  });
  router.post('/close', async (req, res) => {
    const { ownerId } = req.body || {};
    if (!validId(ownerId)) return res.status(422).json({ error: 'Sesi tidak valid.' });
    await pool.releaseOwner(ownerId);
    res.json({ ok: true });
  });
  router.post('/ping', (req, res) => {
    const { ownerId, requestId } = req.body || {};
    if (!validId(ownerId) || !validId(requestId)) return res.status(422).json({ error: 'Sesi tidak valid.' });
    const state = pool.ping(ownerId, requestId);
    if (!state) return res.status(404).json({ error: 'Sesi konversi telah berakhir.' });
    res.json({ ok: true, ...state, sessions: pool.snapshot(ownerId) });
  });
  router.get('/status', (req, res) => {
    const ownerId = req.get('X-Tivora-Owner');
    if (!validId(ownerId)) return res.status(422).json({ error: 'Identitas pemutar tidak valid.' });
    res.json({ ...pool.snapshot(ownerId), capabilities });
  });

  router.get('/:id/:filename', (req, res) => {
    const { id, filename } = req.params;
    const session = /^[a-f0-9]{32}$/.test(id) && pool.get(id);
    if (!session || !/^(index\.m3u8|segment_\d{6,12}\.ts)$/.test(filename)) return res.status(404).json({ error: 'Sesi konversi berakhir. Coba putar kembali channel.' });
    if (session.handle.error) return res.status(502).json({ error: session.handle.error });
    if (filename.endsWith('.ts')) res.setHeader('Cache-Control', 'private, max-age=10');
    res.type(filename.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t');
    res.sendFile(path.join(session.handle.directory, filename), error => { if (error && !res.headersSent && !res.destroyed) res.status(404).end(); });
  });

  router.pool = pool;
  router.capabilities = capabilities;
  router.dispose = () => pool.dispose();
  return router;
}
