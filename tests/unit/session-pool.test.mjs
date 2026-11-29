import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionPool } from '../../lib/session-pool.mjs';

const tick = () => new Promise(resolve => setTimeout(resolve, 5));
function harness(options = {}) {
  let alive = 0;
  let peak = 0;
  let created = 0;
  const handles = [];
  const pool = new SessionPool({
    sweepInterval: 0, capacity: 2, warmTtl: 1000, ...options,
    create: async data => {
      created++; alive++; peak = Math.max(peak, alive);
      let resolveReady;
      let rejectReady;
      const ready = options.pending ? new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }) : Promise.resolve();
      ready.catch(() => {});
      let stopped = false;
      const handle = { ready, data, resolveReady, stop: async () => { if (stopped) return; stopped = true; rejectReady?.(new Error('stopped')); await tick(); alive--; }, diagnostics: () => ({ speed: 1 }) };
      handles.push(handle);
      return handle;
    },
  });
  return { pool, handles, metrics: () => ({ alive, peak, created }) };
}
const args = (ownerId, generation, key = `channel-${generation}`) => ({ ownerId, generation, requestId: `request-${generation}`, key, data: { mode: 'full', maxHeight: 720 } });

test('reuses a warm channel without a new process', async () => {
  const { pool, metrics } = harness();
  try {
    const first = await pool.acquire(args('a', 1, 'one'));
    await pool.release('a', 'request-1');
    const second = await pool.acquire(args('a', 2, 'one'));
    assert.equal(second.id, first.id);
    assert.equal(second.reused, true);
    assert.equal(metrics().created, 1);
    assert.equal(pool.snapshot('a').active, 1);
  } finally { await pool.dispose(); }
  assert.equal(metrics().alive, 0);
});

test('generation guards keep late requests from replacing the newest channel', async () => {
  const { pool } = harness();
  try {
    await pool.acquire(args('a', 3));
    await assert.rejects(pool.acquire(args('a', 2)), { name: 'AbortError' });
    assert.equal(pool.snapshot('a').active, 1);
  } finally { await pool.dispose(); }
});

test('release arriving before acquisition prevents a late orphan process', async () => {
  const { pool, metrics } = harness();
  try {
    await pool.release('a', 'request-1', false);
    await assert.rejects(pool.acquire(args('a', 1)), { name: 'AbortError' });
    assert.equal(metrics().created, 0);
  } finally { await pool.dispose(); }
});

test('concurrent reservations cannot oversubscribe process capacity', async () => {
  const { pool, metrics } = harness();
  try {
    const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map(owner => pool.acquire(args(owner, 1))));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 2);
    assert.equal(metrics().peak, 2);
    assert.equal(pool.metrics.peakProcesses, 2);
  } finally { await pool.dispose(); }
  assert.equal(metrics().alive, 0);
});

test('fast sequential changes evict warm jobs and wait for actual termination', async () => {
  const { pool, metrics } = harness();
  try {
    for (let i = 1; i <= 12; i++) await pool.acquire(args('a', i));
    assert.equal(pool.snapshot('a').active, 1);
    assert.ok(pool.snapshot('a').warm <= 1);
    assert.ok(metrics().peak <= 2);
  } finally { await pool.dispose(); }
});

test('aborting a pending startup stops it and releases its reserved slot', async () => {
  const { pool, handles, metrics } = harness({ pending: true });
  const controller = new AbortController();
  const acquisition = pool.acquire(args('a', 1), controller.signal);
  await tick();
  assert.equal(handles.length, 1);
  controller.abort();
  await assert.rejects(acquisition, { name: 'AbortError' });
  await pool.dispose();
  assert.equal(metrics().alive, 0);
});

test('old release does not terminate a newer lease on the same warm stream', async () => {
  const { pool } = harness();
  try {
    const first = await pool.acquire(args('a', 1, 'one'));
    const second = await pool.acquire(args('a', 2, 'one'));
    await pool.release('a', 'request-1', false);
    assert.equal(first.id, second.id);
    assert.ok(pool.ping('a', 'request-2'));
    assert.equal(pool.snapshot('a').active, 1);
  } finally { await pool.dispose(); }
});

test('closing one player releases all its jobs without touching another player', async () => {
  const { pool } = harness({ capacity: 3 });
  try {
    await pool.acquire(args('a', 1));
    await pool.acquire(args('b', 1));
    await pool.releaseOwner('a');
    assert.equal(pool.snapshot('a').active, 0);
    assert.equal(pool.snapshot('b').active, 1);
    await assert.rejects(pool.acquire(args('a', 2)), { name: 'AbortError' });
  } finally { await pool.dispose(); }
});

test('expired warm streams are reaped even without further user requests', async () => {
  let time = 100;
  const { pool, metrics } = harness({ now: () => time, warmTtl: 50 });
  try {
    await pool.acquire(args('a', 1));
    await pool.release('a', 'request-1');
    time += 51;
    await pool.reap();
    assert.equal(pool.snapshot('a').warm, 0);
    assert.equal(metrics().alive, 0);
  } finally { await pool.dispose(); }
});

test('diagnostics expose counts, not source URLs or owner secrets', async () => {
  const { pool } = harness();
  try {
    await pool.acquire({ ...args('secret-owner', 1), data: { input: 'https://private.example/?token=secret' } });
    const snapshot = JSON.stringify(pool.snapshot('secret-owner'));
    assert.equal(snapshot.includes('https://'), false);
    assert.equal(snapshot.includes('secret-owner'), false);
    assert.equal(snapshot.includes('token='), false);
  } finally { await pool.dispose(); }
});
