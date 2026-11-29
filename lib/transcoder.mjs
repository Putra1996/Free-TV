import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { abortError } from './session-pool.mjs';

const require = createRequire(import.meta.url);
let resolvedFfmpeg;
let resolvedFfprobe;

export function resolveFfmpegBinary(override = process.env.FFMPEG_PATH) {
  if (override) return override;
  if (resolvedFfmpeg) return resolvedFfmpeg;
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 2500 }).status === 0) {
    resolvedFfmpeg = 'ffmpeg';
    return resolvedFfmpeg;
  }
  try {
    const installer = require('@ffmpeg-installer/ffmpeg');
    if (installer?.path && spawnSync(installer.path, ['-version'], { stdio: 'ignore', timeout: 2500 }).status === 0) {
      resolvedFfmpeg = installer.path;
      return resolvedFfmpeg;
    }
  } catch { /* Optional bundled FFmpeg is not installed. */ }
  return 'ffmpeg';
}

export function resolveFfprobeBinary(override = process.env.FFPROBE_PATH) {
  if (override) return override;
  if (resolvedFfprobe) return resolvedFfprobe;
  if (spawnSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 2500 }).status === 0) {
    resolvedFfprobe = 'ffprobe';
    return resolvedFfprobe;
  }
  try {
    const installer = require('ffprobe-static');
    if (installer?.path && spawnSync(installer.path, ['-version'], { stdio: 'ignore', timeout: 2500 }).status === 0) {
      resolvedFfprobe = installer.path;
      return resolvedFfprobe;
    }
  } catch { /* Optional bundled FFprobe is not installed. */ }
  return 'ffprobe';
}

const featureCache = new Map();
export function ffmpegFeatures(binary = resolveFfmpegBinary()) {
  if (featureCache.has(binary)) return featureCache.get(binary);
  const hlsHelp = spawnSync(binary, ['-hide_banner', '-h', 'demuxer=hls'], { encoding: 'utf8', timeout: 3000 }).stdout || '';
  const muxerHelp = spawnSync(binary, ['-hide_banner', '-h', 'muxer=hls'], { encoding: 'utf8', timeout: 3000 }).stdout || '';
  const globalHelp = spawnSync(binary, ['-hide_banner', '-h', 'full'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 4000 }).stdout || '';
  const versionOut = spawnSync(binary, ['-version'], { encoding: 'utf8', timeout: 3000 }).stdout || '';
  const majorMatch = /ffmpeg version (\d+)\./.exec(versionOut);
  const modernFfmpeg = majorMatch ? Number(majorMatch[1]) >= 5 : false;
  const features = {
    hlsOptions: [
      '-allowed_extensions', 'ALL',
      ...(hlsHelp.includes('allowed_segment_extensions') ? ['-allowed_segment_extensions', 'ALL'] : []),
      ...(hlsHelp.includes('extension_picky') ? ['-extension_picky', '0'] : []),
      '-live_start_index', '-2',
    ],
    statsPeriod: globalHelp.includes('stats_period'),
    supportsTempFile: modernFfmpeg && muxerHelp.includes('temp_file'),
  };
  featureCache.set(binary, features);
  return features;
}

export function hlsInputOptions(binary = resolveFfmpegBinary()) {
  return ffmpegFeatures(binary).hlsOptions;
}

export function transcodeArguments({ input, directory, mode = 'full', maxHeight = 720, kind = 'hls', isLive = true, threads = 2, hlsOptions = [], statsPeriod = true, supportsTempFile = true }) {
  const height = [480, 720, 1080, 1440, 2160].includes(Number(maxHeight)) ? Number(maxHeight) : 720;
  const width = Math.round(height * 16 / 9 / 2) * 2;
  const bitrate = { 480: 1100, 720: 2800, 1080: 5000, 1440: 8500, 2160: 16000 }[height];
  const filter = `bwdif=mode=send_frame:parity=auto:deint=interlaced,scale=w='trunc(iw*sar/2)*2':h=ih,setsar=1,scale=w='min(${width},iw)':h='min(${height},ih)':force_original_aspect_ratio=decrease,scale=w='trunc(iw/2)*2':h='trunc(ih/2)*2',fps=30`;
  const videoOptions = mode === 'full'
    ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '24', '-maxrate', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`, '-threads', String(Math.min(4, Math.max(1, Number(threads) || 2))), '-filter_threads', '1', '-vf', filter, '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0']
    : ['-c:v', 'copy'];
  const hlsFlags = supportsTempFile ? 'delete_segments+independent_segments+temp_file' : 'delete_segments+independent_segments';
  return [
    '-hide_banner', '-loglevel', 'warning', '-nostats', '-nostdin',
    '-protocol_whitelist', 'http,https,tcp,tls,crypto', '-rw_timeout', '12000000',
    '-fflags', '+genpts+discardcorrupt+nobuffer', '-analyzeduration', '500000', '-probesize', '500000',
    ...(!isLive || kind === 'native' ? ['-re'] : []), ...(kind === 'hls' ? hlsOptions : []),
    '-threads', String(Math.min(4, Math.max(1, Number(threads) || 2))),
    '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    ...videoOptions, '-c:a', 'aac', '-b:a', height === 480 ? '96k' : '128k', '-ac', '2', '-ar', '48000',
    '-max_muxing_queue_size', '1024', '-avoid_negative_ts', 'make_zero',
    '-progress', 'pipe:3', ...(statsPeriod ? ['-stats_period', '1'] : []),
    '-f', 'hls', '-hls_time', '1', '-hls_init_time', '1', '-hls_list_size', '10', '-hls_delete_threshold', '3',
    '-hls_flags', hlsFlags,
    '-hls_segment_filename', path.join(directory, 'segment_%06d.ts'), path.join(directory, 'index.m3u8'),
  ];
}

export async function createTranscoder({ input, mode, maxHeight, kind, isLive = true, signal, threads = Number(process.env.FFMPEG_THREADS || 2) }) {
  const directory = await mkdtemp(path.join(tmpdir(), 'tivora-v2-'));
  if (signal?.aborted) { await rm(directory, { recursive: true, force: true }); throw abortError(); }
  const binary = resolveFfmpegBinary();
  const features = ffmpegFeatures(binary);
  const args = transcodeArguments({ input, directory, mode, maxHeight, kind, isLive, threads, hlsOptions: features.hlsOptions, statsPeriod: features.statsPeriod, supportsTempFile: features.supportsTempFile });
  let child;
  try { child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] }); }
  catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
  let ended = false;
  let error = '';
  let lastLog = '';
  let progressBuffer = '';
  let progress = {};
  let stopped;
  let poll;
  let deadline;
  let settled = false;
  let resolveReady;
  let rejectReady;
  let resolveClosed;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {});
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const settle = failure => {
    if (settled) return;
    settled = true;
    clearTimeout(poll);
    clearTimeout(deadline);
    if (failure) rejectReady(failure);
    else resolveReady();
  };
  child.stderr.on('data', chunk => { lastLog = (lastLog + String(chunk)).slice(-3000); });
  child.stdio[3].on('data', chunk => {
    progressBuffer = (progressBuffer + String(chunk)).slice(-10000);
    const lines = progressBuffer.split('\n');
    progressBuffer = lines.pop();
    for (const line of lines) {
      const index = line.indexOf('=');
      if (index > 0) progress[line.slice(0, index)] = line.slice(index + 1).trim();
    }
  });
  child.once('error', cause => {
    error = cause.code === 'ENOENT' ? 'FFmpeg belum terpasang. Mode kompatibel memerlukan FFmpeg.' : 'Proses konversi tidak dapat dimulai.';
    settle(new Error(error));
  });
  child.once('close', code => {
    ended = true;
    if (code !== 0 && !stopped && !error) error = 'Konversi berhenti. Sumber mungkin offline atau codec tidak didukung.';
    if (!settled) settle(new Error(error || 'Sumber berakhir sebelum video siap.'));
    resolveClosed();
  });
  const stop = () => {
    if (stopped) return stopped;
    stopped = (async () => {
      signal?.removeEventListener('abort', abort);
      settle(abortError());
      if (!ended) {
        child.kill('SIGTERM');
        const force = setTimeout(() => { if (!ended) child.kill('SIGKILL'); }, 2000);
        force.unref?.();
        await closed;
        clearTimeout(force);
      }
      await rm(directory, { recursive: true, force: true });
    })();
    return stopped;
  };
  const abort = () => { stop().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const checkReady = async () => {
    if (settled) return;
    try {
      const manifest = await readFile(path.join(directory, 'index.m3u8'), 'utf8');
      const count = (manifest.match(/#EXTINF:/g) || []).length;
      if (count >= 1) { settle(); return; }
    } catch { /* The muxer atomically publishes the manifest after its first segment. */ }
    if (!settled) poll = setTimeout(checkReady, 50);
  };
  if (!settled) {
    deadline = setTimeout(() => { error = 'Sumber terlalu lama menyiapkan video kompatibel.'; settle(new Error(error)); }, 25000);
    checkReady();
  }
  return {
    directory, pid: child.pid, ready, closed, stop,
    get ended() { return ended; }, get error() { return error; },
    diagnostics: () => ({ mode, maxHeight, speed: Number.parseFloat(progress.speed) || null, fps: Number.parseFloat(progress.fps) || null, error: error || null }),
    debugLog: () => lastLog.replace(/https?:\/\/\S+/g, '[sumber]'),
  };
}
