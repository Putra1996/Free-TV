import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionPool, conversionCost } from '../../lib/session-pool.mjs';

const request = (generation, maxHeight, ownerId = 'player') => ({ ownerId, requestId: `lease-${generation}`, generation, key: `${ownerId}-${maxHeight}-${generation}`, data: { mode: 'full', maxHeight } });

test('conversion work weights distinguish remux, HD, Full HD and 4K', () => {
  assert.equal(conversionCost({ mode: 'audio' }), 0.25);
  assert.equal(conversionCost({ mode: 'full', maxHeight: 720 }), 1);
  assert.equal(conversionCost({ mode: 'full', maxHeight: 1080 }), 2);
  assert.equal(conversionCost({ mode: 'full', maxHeight: 2160 }), 4);
});

test('Full HD evicts a standby HD encoder on a two-unit server', async () => {
  let activeWork = 0;
  let peak = 0;
  const pool = new SessionPool({ capacity: 3, computeBudget: 2, sweepInterval: 0, create: async data => { const cost = conversionCost(data); activeWork += cost; peak = Math.max(peak, activeWork); let stopped = false; return { ready: Promise.resolve(), stop: async () => { if (!stopped) { stopped = true; activeWork -= cost; } } }; } });
  try {
    await pool.acquire(request(1, 720));
    await pool.acquire(request(2, 1080));
    assert.equal(pool.snapshot('player').active, 1);
    assert.equal(pool.snapshot('player').warm, 0);
    assert.equal(activeWork, 2);
    assert.ok(peak <= 2);
  } finally { await pool.dispose(); }
  assert.equal(activeWork, 0);
});

test('heavy work does not terminate another player active stream to obtain CPU', async () => {
  const pool = new SessionPool({ capacity: 3, computeBudget: 2, sweepInterval: 0, create: async () => ({ ready: Promise.resolve(), stop: async () => {} }) });
  try {
    await pool.acquire(request(1, 1080, 'a'));
    await assert.rejects(pool.acquire(request(1, 720, 'b')), error => error.code === 'CPU_BUDGET');
    assert.equal(pool.snapshot('a').active, 1);
    assert.equal(pool.snapshot('b').active, 0);
  } finally { await pool.dispose(); }
});

test('two HD jobs can still support warm channel handover within the CPU budget', async () => {
  const pool = new SessionPool({ capacity: 3, computeBudget: 2, sweepInterval: 0, create: async () => ({ ready: Promise.resolve(), stop: async () => {} }) });
  try {
    const a = { ...request(1, 720), key: 'a' };
    const first = await pool.acquire(a);
    await pool.acquire({ ...request(2, 720), key: 'b' });
    const back = await pool.acquire({ ...request(3, 720), key: 'a' });
    assert.equal(back.id, first.id);
    assert.equal(back.reused, true);
    assert.equal(pool.snapshot('player').computeUsed, 2);
  } finally { await pool.dispose(); }
});
