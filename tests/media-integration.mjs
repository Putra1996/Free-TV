import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createTranscoder, transcodeArguments, hlsInputOptions, resolveFfprobeBinary } from '../lib/transcoder.mjs';
import { generateMedia, mediaDirectory } from './support/generate-media.mjs';

await generateMedia();
const run = promisify(execFile);
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/api/stream') {
      const text = await readFile(path.join(mediaDirectory, '1080/index.m3u8'), 'utf8');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(text.replace(/^(segment_\d{3}\.ts)$/gm, '/fixture/$1'));
    } else if (/^\/fixture\/segment_\d{3}\.ts$/.test(url.pathname)) {
      res.setHeader('Content-Type', 'video/mp2t');
      res.end(await readFile(path.join(mediaDirectory, '1080', path.basename(url.pathname))));
    } else { res.statusCode = 404; res.end(); }
  } catch { res.statusCode = 500; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let handle;
const source = `http://127.0.0.1:${server.address().port}/api/stream?token=local-fixture&signature=local-fixture`;
try {
  const controller = new AbortController();
  handle = await createTranscoder({ input: source, mode: 'full', maxHeight: 1080, kind: 'hls', isLive: false, signal: controller.signal });
  await handle.ready;
  const manifest = await readFile(path.join(handle.directory, 'index.m3u8'), 'utf8');
  assert.match(manifest, /#EXTINF:/);
  const firstSegment = manifest.split('\n').find(line => line.endsWith('.ts'));
  const { stdout } = await run(resolveFfprobeBinary(), ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height', '-of', 'json', path.join(handle.directory, firstSegment)], { timeout: 15000 });
  const streams = JSON.parse(stdout).streams;
  assert.ok(streams.some(stream => stream.codec_type === 'video' && stream.codec_name === 'h264' && stream.width === 1920 && stream.height === 1080));
  assert.ok(streams.some(stream => stream.codec_type === 'audio' && stream.codec_name === 'aac'));
  console.log('Real FFmpeg integration passed: 1920×1080 H.264 + AAC from isolated fixtures.');
  const directory = handle.directory;
  const pid = handle.pid;
  await handle.stop();
  await assert.rejects(access(directory));
  assert.throws(() => process.kill(pid, 0));
  console.log('Cleanup verified: FFmpeg exited and temporary media files were removed.');
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(createTranscoder({ input: source, mode: 'full', maxHeight: 720, kind: 'hls', signal: cancelled.signal }), { name: 'AbortError' });
  console.log('Pre-cancelled conversions do not start a process.');
} catch (error) {
  if (handle) console.error('Sanitized FFmpeg output:', handle.debugLog());
  throw error;
} finally {
  await handle?.stop();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
