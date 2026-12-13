import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMediaContentType } from '../../lib/media-content-type.mjs';

test('segmen .ts dengan Content-Type ngawur dinormalkan ke video/mp2t', () => {
  assert.equal(normalizeMediaContentType('https://op-flashcon-digdayahd-1.dens.tv/h/h06/a.ts', 'text/vnd.trolltech.linguist'), 'video/mp2t');
  assert.equal(normalizeMediaContentType('https://x/a.ts?token=1', ''), 'video/mp2t');
});

test('tipe media yang sudah benar dibiarkan', () => {
  assert.equal(normalizeMediaContentType('https://x/a.ts', 'video/mp2t'), 'video/mp2t');
  assert.equal(normalizeMediaContentType('https://x/a.m4s', 'audio/mp4'), 'audio/mp4');
});

test('manifest dan berkas non-media tidak diubah', () => {
  assert.equal(normalizeMediaContentType('https://x/index.m3u8', 'application/vnd.apple.mpegurl'), 'application/vnd.apple.mpegurl');
  assert.equal(normalizeMediaContentType('https://x/logo.png', 'image/png'), 'image/png');
});

test('segmen m4s/aac tanpa tipe yang benar ikut dinormalkan', () => {
  assert.equal(normalizeMediaContentType('https://x/a.m4s', 'application/octet-stream'), 'video/mp4');
  assert.equal(normalizeMediaContentType('https://x/a.aac', 'text/plain'), 'audio/aac');
});
