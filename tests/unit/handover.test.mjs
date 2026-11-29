import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionPool } from '../../lib/session-pool.mjs';

// Regression: releasing B before acquiring warm A used to evict A during the debounce gap.
test('transactional A→B→A handover reuses A before retiring B', async () => {
  let creates = 0;
  const pool = new SessionPool({ sweepInterval: 0, capacity: 3, create: async () => { creates++; return { ready: Promise.resolve(), stop: async () => {} }; } });
  const acquire = (generation, key) => pool.acquire({ ownerId: 'same-player', requestId: `lease-${generation}`, generation, key, data: {} });
  try {
    const first = await acquire(1, 'channel-a');
    await acquire(2, 'channel-b');
    await pool.release('same-player', 'lease-1', true);
    const back = await acquire(3, 'channel-a');
    await pool.release('same-player', 'lease-2', true);
    assert.equal(back.reused, true);
    assert.equal(back.id, first.id);
    assert.equal(creates, 2);
    assert.equal(pool.snapshot('same-player').active, 1);
    assert.equal(pool.snapshot('same-player').warm, 1);
  } finally { await pool.dispose(); }
});
