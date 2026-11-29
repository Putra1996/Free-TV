import { randomBytes } from 'node:crypto';

export function abortError(message = 'Permintaan pemutar sudah digantikan.') {
  return Object.assign(new Error(message), { name: 'AbortError', code: 'SUPERSEDED' });
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(abortError()); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

// Capacity includes starting AND terminating processes. A slot is released only after stop().
export function conversionCost(data = {}) {
  if (data.mode === 'audio') return 0.25;
  if (data.maxHeight >= 2160) return 4;
  if (data.maxHeight >= 1440) return 3;
  if (data.maxHeight >= 1080) return 2;
  return 1;
}

export class SessionPool {
  constructor({ create, capacity = 3, computeBudget = Infinity, warmTtl = 18000, idleTtl = 65000, lifetime = 6 * 60 * 60 * 1000, now = Date.now, sweepInterval = 2000 } = {}) {
    this.create = create;
    this.capacity = Math.max(1, Math.min(8, Number.isFinite(Number(capacity)) ? Math.floor(Number(capacity)) : 3));
    this.computeBudget = computeBudget === Infinity ? Infinity : Math.max(0.25, Math.min(16, Number(computeBudget) || 2));
    this.warmTtl = warmTtl;
    this.idleTtl = idleTtl;
    this.lifetime = lifetime;
    this.now = now;
    this.sessions = new Map();
    this.leases = new Map();
    this.intents = new Map();
    this.cancelled = new Map();
    this.closedOwners = new Map();
    this.ownerMetrics = new Map();
    this.queue = Promise.resolve();
    this.disposed = false;
    this.metrics = { created: 0, reused: 0, stopped: 0, cancelled: 0, peakProcesses: 0 };
    if (sweepInterval) {
      this.sweeper = setInterval(() => this.reap().catch(() => {}), sweepInterval);
      this.sweeper.unref?.();
    }
  }

  run(action) {
    const result = this.queue.then(action, action);
    this.queue = result.catch(() => {});
    return result;
  }

  count(ownerId, field) {
    const metric = this.ownerMetrics.get(ownerId) || { created: 0, reused: 0, stopped: 0, cancelled: 0 };
    metric[field]++;
    metric.touched = this.now();
    this.ownerMetrics.set(ownerId, metric);
    this.metrics[field]++;
  }

  async stop(session) {
    if (session.stopPromise) return session.stopPromise;
    session.phase = 'stopping';
    session.controller.abort();
    for (const leaseKey of session.leases) this.leases.delete(leaseKey);
    session.leases.clear();
    session.stopPromise = (async () => {
      try { await session.handle?.stop(); }
      finally {
        this.sessions.delete(session.id);
        this.count(session.ownerId, 'stopped');
      }
    })();
    return session.stopPromise;
  }

  async releaseUnlocked(leaseKey, warm) {
    const lease = this.leases.get(leaseKey);
    if (!lease) return;
    this.leases.delete(leaseKey);
    const session = this.sessions.get(lease.sessionId);
    if (!session) return;
    session.leases.delete(leaseKey);
    if (!session.leases.size) {
      if (warm && session.phase === 'ready' && !session.handle?.error && !session.handle?.ended && this.warmTtl > 0) session.idleSince = this.now();
      else await this.stop(session);
    }
  }

  async trimWarm(ownerId) {
    const warm = [...this.sessions.values()].filter(session => session.ownerId === ownerId && !session.leases.size && session.phase === 'ready').sort((a, b) => b.idleSince - a.idleSince);
    // At most the last watched channel stays warm; no speculative channel prefetching.
    for (const session of warm.slice(1)) await this.stop(session);
  }

  async acquire({ ownerId, requestId, generation, key, data }, signal) {
    const leaseKey = `${ownerId}:${requestId}`;
    const onAbort = () => { this.release(ownerId, requestId, false).catch(() => {}); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let acquired;
    try {
      acquired = await this.run(async () => {
        if (this.disposed || signal?.aborted || this.cancelled.has(leaseKey) || this.closedOwners.has(ownerId)) throw abortError();
        const intent = this.intents.get(ownerId);
        if (intent && generation < intent.generation) throw abortError();
        this.intents.set(ownerId, { generation, touched: this.now() });
        const existingLease = this.leases.get(leaseKey);
        if (existingLease) {
          const existing = this.sessions.get(existingLease.sessionId);
          if (!existing || existing.key !== key || existingLease.generation !== generation) throw abortError();
          return { session: existing, reused: true };
        }
        await this.reapUnlocked();
        let session = [...this.sessions.values()].find(item => item.ownerId === ownerId && item.key === key && ['starting', 'ready'].includes(item.phase) && !item.handle?.error && !item.handle?.ended);
        if (session) {
          session.leases.add(leaseKey);
          session.idleSince = null;
          session.touched = this.now();
          this.leases.set(leaseKey, { ownerId, requestId, generation, sessionId: session.id });
        }
        for (const [id, lease] of [...this.leases]) {
          if (lease.ownerId === ownerId && lease.generation < generation) await this.releaseUnlocked(id, true);
        }
        await this.trimWarm(ownerId);
        if (signal?.aborted || this.cancelled.has(leaseKey)) throw abortError();
        if (session) {
          this.count(ownerId, 'reused');
          return { session, reused: true };
        }
        const cost = conversionCost(data);
        const allocated = () => [...this.sessions.values()].reduce((total, item) => total + conversionCost(item.data), 0);
        if (cost > this.computeBudget) throw Object.assign(new Error('Kualitas ini memerlukan anggaran konversi lebih besar dari kapasitas server.'), { status: 503, code: 'CPU_BUDGET' });
        const fits = () => this.sessions.size < this.capacity && allocated() + cost <= this.computeBudget;
        if (!fits()) {
          const idle = [...this.sessions.values()].filter(item => !item.leases.size).sort((a, b) => (a.idleSince ?? a.created) - (b.idleSince ?? b.created));
          for (const item of idle) {
            await this.stop(item);
            if (fits()) break;
          }
        }
        if (!fits()) throw Object.assign(new Error('Anggaran konversi sedang digunakan. Tutup pemutar lain atau pilih kualitas lebih ringan.'), { status: 503, code: this.sessions.size >= this.capacity ? 'CAPACITY' : 'CPU_BUDGET' });
        const now = this.now();
        session = { id: randomBytes(16).toString('hex'), key, ownerId, data, phase: 'starting', created: now, touched: now, idleSince: null, leases: new Set([leaseKey]), controller: new AbortController() };
        this.sessions.set(session.id, session);
        this.leases.set(leaseKey, { ownerId, requestId, generation, sessionId: session.id });
        this.count(ownerId, 'created');
        this.metrics.peakProcesses = Math.max(this.metrics.peakProcesses, this.sessions.size);
        try {
          session.handle = await this.create({ id: session.id, ...data, signal: session.controller.signal });
          session.ready = Promise.resolve(session.handle.ready).then(() => {
            if (session.phase === 'stopping' || session.controller.signal.aborted) throw abortError();
            session.phase = 'ready';
            return session;
          });
          session.ready.catch(() => {});
          if (signal?.aborted || this.cancelled.has(leaseKey)) { await this.stop(session); throw abortError(); }
        } catch (error) { await this.stop(session); throw error; }
        return { session, reused: false };
      });
      const session = await waitWithSignal(acquired.session.ready, signal);
      if (!this.leases.has(leaseKey) || this.intents.get(ownerId)?.generation !== generation) throw abortError();
      session.touched = this.now();
      return { id: session.id, requestId, reused: acquired.reused, data: session.data, diagnostics: session.handle.diagnostics?.() || {} };
    } catch (error) {
      await this.release(ownerId, requestId, false);
      throw error;
    } finally { signal?.removeEventListener('abort', onAbort); }
  }

  release(ownerId, requestId, warm = true) {
    const leaseKey = `${ownerId}:${requestId}`;
    // The cancellation tombstone is synchronous, even if reservation is awaiting filesystem work.
    this.cancelled.set(leaseKey, this.now());
    return this.run(async () => {
      if (!warm && this.leases.has(leaseKey)) this.count(ownerId, 'cancelled');
      await this.releaseUnlocked(leaseKey, warm);
      await this.trimWarm(ownerId);
    });
  }

  releaseOwner(ownerId) {
    this.closedOwners.set(ownerId, this.now());
    return this.run(async () => {
      for (const session of [...this.sessions.values()]) if (session.ownerId === ownerId) await this.stop(session);
      this.intents.delete(ownerId);
    });
  }

  ping(ownerId, requestId) {
    const lease = this.leases.get(`${ownerId}:${requestId}`);
    const session = lease && this.sessions.get(lease.sessionId);
    if (!session || session.phase === 'stopping') return null;
    session.touched = this.now();
    return { phase: session.phase, ...(session.handle?.diagnostics?.() || {}) };
  }

  get(id) {
    const session = this.sessions.get(id);
    if (!session || session.phase !== 'ready') return null;
    if (session.leases.size) session.touched = this.now();
    return session;
  }

  async reapUnlocked() {
    const now = this.now();
    for (const session of [...this.sessions.values()]) {
      if (now - session.created > this.lifetime || (session.idleSince !== null && now - session.idleSince >= this.warmTtl) || now - session.touched > this.idleTtl) await this.stop(session);
    }
    for (const [key, created] of this.cancelled) if (now - created > 65000) this.cancelled.delete(key);
    for (const [key, created] of this.closedOwners) if (now - created > 120000) this.closedOwners.delete(key);
    for (const [owner, value] of this.intents) if (now - value.touched > this.idleTtl && ![...this.sessions.values()].some(item => item.ownerId === owner)) this.intents.delete(owner);
    for (const [owner, metric] of this.ownerMetrics) if (now - metric.touched > 300000) this.ownerMetrics.delete(owner);
  }

  reap() { return this.run(() => this.reapUnlocked()); }

  snapshot(ownerId) {
    const sessions = [...this.sessions.values()].filter(item => item.ownerId === ownerId);
    return {
      active: sessions.filter(item => item.leases.size && item.phase === 'ready').length,
      starting: sessions.filter(item => item.phase === 'starting').length,
      warm: sessions.filter(item => !item.leases.size && item.phase === 'ready').length,
      stopping: sessions.filter(item => item.phase === 'stopping').length,
      capacity: this.capacity,
      computeBudget: Number.isFinite(this.computeBudget) ? this.computeBudget : null,
      computeUsed: sessions.reduce((total, item) => total + conversionCost(item.data), 0),
      streams: sessions.map(item => ({ phase: item.phase, mode: item.data.mode, maxHeight: item.data.maxHeight, running: !item.handle?.ended, ageMs: this.now() - item.created, warmAgeMs: item.idleSince === null ? null : this.now() - item.idleSince, ...(item.handle?.diagnostics?.() || {}) })),
      metrics: this.ownerMetrics.has(ownerId) ? { ...this.ownerMetrics.get(ownerId), touched: undefined } : { created: 0, reused: 0, stopped: 0, cancelled: 0 },
    };
  }

  async dispose() {
    this.disposed = true;
    clearInterval(this.sweeper);
    await this.run(async () => { for (const session of [...this.sessions.values()]) await this.stop(session); });
  }
}
