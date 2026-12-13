import test from 'node:test';
import assert from 'node:assert/strict';
import { isRelaySideFailure } from '../../src/lib/https-relay.js';

test('penolakan relay sendiri dianggap masalah relay, bukan kanal mati', () => {
  assert.equal(isRelaySideFailure({ status: 403, via: 'edge-relay', relayRefused: true }), true);
});

test('403 dari host sumber tetap dianggap masalah kanal', () => {
  assert.equal(isRelaySideFailure({ status: 403, via: 'edge-relay' }), false);
});

test('429/5xx lewat gateway relay tetap dianggap masalah relay', () => {
  assert.equal(isRelaySideFailure({ status: 520, via: 'extra-relay-0' }), true);
  assert.equal(isRelaySideFailure({ status: 429, via: 'custom' }), true);
});
