import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaSigner, rewriteManifest } from '../../lib/media-tokens.mjs';
import { cleanHeaders } from '../../lib/upstream.mjs';

const query = value => Object.fromEntries(new URL(value, 'https://local.example').searchParams);

test('media signatures are scoped, time-limited, and reject changed payloads', () => {
  let now = 1000;
  const signer = createMediaSigner('unit-test-key', () => now);
  const signed = signer.sign('https://media.example/root.m3u8');
  assert.equal(signer.verify(query(signed)).url, 'https://media.example/root.m3u8');
  assert.throws(() => signer.verify(query(signed), 'image'), /berakhir/);
  const changed = query(signed); changed.token += 'a';
  assert.throws(() => signer.verify(changed), /tidak valid/);
  assert.throws(() => signer.verify({ token: 'test', signature: 'é'.repeat(43) }), /tidak valid/);
  now += 13 * 60 * 60 * 1000;
  assert.throws(() => signer.verify(query(signed)), /berakhir/);
});

test('warm-cache fingerprints do not change with expiring token timestamps', () => {
  let now = 1000;
  const signer = createMediaSigner('unit-test-key', () => now);
  const first = signer.sign('https://media.example/a.m3u8');
  now += 5000;
  const second = signer.sign('https://media.example/a.m3u8');
  assert.notEqual(first, second);
  assert.equal(signer.fingerprint(signer.verify(query(first)).url), signer.fingerprint(signer.verify(query(second)).url));
  assert.notEqual(signer.fingerprint('https://media.example/a.m3u8', { referer: 'https://one.example/' }), signer.fingerprint('https://media.example/a.m3u8', { referer: 'https://two.example/' }));
});

test('nested HLS manifests, relative media and key URIs remain behind the proxy', () => {
  const signer = createMediaSigner('unit-test-key');
  const manifest = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../key.bin"\n#EXTINF:2,\npart.ts\n';
  const rewritten = rewriteManifest(manifest, 'https://media.example/live/index.m3u8', {}, signer.sign);
  const key = /URI="([^"]+)"/.exec(rewritten)[1];
  const segment = rewritten.split('\n').find(line => line.startsWith('/api/stream'));
  assert.equal(signer.verify(query(key)).url, 'https://media.example/key.bin');
  assert.equal(signer.verify(query(segment)).url, 'https://media.example/live/part.ts');
  assert.throws(() => rewriteManifest('#EXTM3U\nfile:///example', 'https://media.example/', {}, signer.sign), /Protokol/);
});

test('null and malformed header objects do not crash the media service', () => {
  assert.match(cleanHeaders(null)['user-agent'], /Tivora/);
  assert.equal(cleanHeaders(['bad']).authorization, undefined);
  assert.equal(cleanHeaders({ referer: 'bad\0header' }).referer, undefined);
});
