import test from 'node:test';
import assert from 'node:assert/strict';
import { transcodeArguments } from '../../lib/transcoder.mjs';

const defaults = { input: 'http://127.0.0.1:3000/api/stream?token=test&signature=test', directory: '/tmp/tivora-test', mode: 'full', kind: 'hls', isLive: true };

test('1080p and 4K conversion use explicit bounded output sizes, never upscaling the source', () => {
  const hd = transcodeArguments({ ...defaults, maxHeight: 1080 });
  const uhd = transcodeArguments({ ...defaults, maxHeight: 2160 });
  assert.match(hd[hd.indexOf('-vf') + 1], /min\(1920,iw\)/);
  assert.match(hd[hd.indexOf('-vf') + 1], /min\(1080,ih\)/);
  assert.match(uhd[uhd.indexOf('-vf') + 1], /min\(3840,iw\)/);
  assert.match(uhd[uhd.indexOf('-vf') + 1], /min\(2160,ih\)/);
});

test('live HLS is not artificially read at realtime speed while VOD is bounded', () => {
  assert.equal(transcodeArguments(defaults).includes('-re'), false);
  assert.equal(transcodeArguments({ ...defaults, isLive: false }).includes('-re'), true);
  assert.equal(transcodeArguments({ ...defaults, kind: 'native' }).includes('-re'), true);
});

test('direct TS and files do not receive HLS-only demuxer flags', () => {
  const flags = ['-allowed_extensions', 'ALL'];
  assert.equal(transcodeArguments({ ...defaults, kind: 'mpegts', hlsOptions: flags }).includes('-allowed_extensions'), false);
  assert.equal(transcodeArguments({ ...defaults, hlsOptions: flags }).includes('-allowed_extensions'), true);
});

test('both decoder and encoder concurrency are capped', () => {
  const args = transcodeArguments({ ...defaults, threads: 100 });
  const positions = args.map((value, index) => value === '-threads' ? index : -1).filter(index => index >= 0);
  assert.equal(positions.length, 2);
  for (const index of positions) assert.equal(args[index + 1], '4');
});

test('audio-only compatibility copies original video instead of silently lowering it', () => {
  const args = transcodeArguments({ ...defaults, mode: 'audio' });
  assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
  assert.equal(args.includes('-vf'), false);
  assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
});
