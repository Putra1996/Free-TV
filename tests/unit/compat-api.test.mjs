import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../server.js';

async function fixture() {
  let alive = 0;
  const service = createApplication({ port: 3000, signingKey: 'local-unit-key', compatibility: { capacity: 2, create: async () => { alive++; let stopped = false; return { ready: Promise.resolve(), diagnostics: () => ({ speed: 1 }), stop: async () => { if (!stopped) { alive--; stopped = true; } } }; } } });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...service, alive: () => alive, base, post: (route, body, extraHeaders = {}) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', ...extraHeaders }, body: JSON.stringify(body) }), end: async () => { await service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

test('conversion verifies stream signatures before allocating any worker', async () => {
  const app = await fixture();
  try {
    const response = await app.post('/api/compat/acquire', { ownerId: randomUUID(), requestId: randomUUID(), generation: 1, streamUrl: '/api/stream?token=invalid&signature=invalid' });
    assert.equal(response.status, 422);
    assert.equal(app.alive(), 0);
  } finally { await app.end(); }
});

test('leases are owner-scoped and closing a player clears its active and warm sessions', async () => {
  const app = await fixture();
  const ownerId = randomUUID();
  const requestId = randomUUID();
  try {
    const streamUrl = app.signer.sign('https://media.example/a.m3u8');
    const response = await app.post('/api/compat/acquire', { ownerId, requestId, generation: 1, streamUrl, quality: '2160', mode: 'full' });
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.maxHeight, 1080);
    assert.equal(session.serverLimit, 1080);
    assert.equal((await app.post('/api/compat/ping', { ownerId: randomUUID(), requestId })).status, 404);
    await app.post('/api/compat/close', { ownerId: randomUUID() });
    assert.equal(app.alive(), 1);
    await app.post('/api/compat/release', { ownerId, requestId, warm: true });
    const status = await (await fetch(app.base + '/api/compat/status', { headers: { 'X-Tivora-Owner': ownerId } })).json();
    assert.equal(status.warm, 1);
    assert.equal(JSON.stringify(status).includes(streamUrl), false);
    await app.post('/api/compat/close', { ownerId });
    assert.equal(app.alive(), 0);
  } finally { await app.end(); }
});

test('cross-site conversion requests are rejected before starting a worker', async () => {
  const app = await fixture();
  try {
    const response = await app.post('/api/compat/acquire', { ownerId: randomUUID(), requestId: randomUUID(), generation: 1, streamUrl: app.signer.sign('https://media.example/a.m3u8') }, { 'sec-fetch-site': 'cross-site' });
    assert.equal(response.status, 403);
    assert.equal(app.alive(), 0);
  } finally { await app.end(); }
});
