import test from 'node:test';
import assert from 'node:assert/strict';
import { validatedProxyUrl } from '../../lib/compatibility.mjs';

test('conversion only accepts a signed local proxy path', () => {
  assert.equal(validatedProxyUrl('/api/stream?token=example&signature=signature', 3000), 'http://127.0.0.1:3000/api/stream?token=example&signature=signature');
  for (const value of ['https://example.com/live.m3u8', 'file:///etc/hosts', '//example.com/api/stream?token=a&signature=b', '/api/stream?token=a', '/api/other?token=a&signature=b', '', null]) {
    assert.throws(() => validatedProxyUrl(value), /tidak valid/);
  }
});
