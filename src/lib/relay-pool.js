// Status & pemeriksaan kumpulan relay. Modul ini sengaja terpisah dan hanya
// diimpor oleh halaman Pengaturan (chunk malas) supaya tidak menambah berat
// bundel awal — dua kali lipat ringkasan relay tidak boleh memperlambat buka app.
import {
  getCloudflareRelayUrl,
  getExtraRelayUrls,
  getPagesPlaybackRelayUrl,
  getRelayDownSnapshot,
  getSameOriginEdgeRelayUrl,
} from './https-relay.js';

const LABELS = {
  'edge-relay': 'Worker utama',
  'edge-relay-backup': 'Cadangan Vercel',
};

function relayEntries() {
  const list = [];
  const worker = getCloudflareRelayUrl();
  if (worker) list.push({ id: 'edge-relay', url: worker });
  const backup = getSameOriginEdgeRelayUrl() || getPagesPlaybackRelayUrl();
  if (backup && backup !== worker) list.push({ id: 'edge-relay-backup', url: backup });
  getExtraRelayUrls().forEach((url, index) => list.push({ id: `extra-relay-${index}`, url }));
  return list;
}

// Ringkasan siap-render untuk panel Pengaturan: relay mana sedang dijeda karena
// kuota/5xx, dan berapa detik lagi sampai dicoba kembali.
export function getRelayPoolStatus(now = Date.now()) {
  const down = getRelayDownSnapshot() || {};
  const entries = relayEntries().map((entry, index) => {
    const until = Number(down[entry.id]) || 0;
    const retryInSec = until > now ? Math.ceil((until - now) / 1000) : 0;
    return {
      ...entry,
      label: LABELS[entry.id] || `Worker tambahan ${index - 1}`,
      down: retryInSec > 0,
      retryInSec,
      template: entry.url.includes('{url}'),
    };
  });
  return {
    total: entries.length,
    downCount: entries.filter(entry => entry.down).length,
    extraCount: entries.filter(entry => entry.id.startsWith('extra-relay-')).length,
    entries,
  };
}

async function pingRelay(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const target = url.includes('{url}') ? url.replace('{url}', encodeURIComponent('https://example.com/')) : `${url}${url.includes('?') ? '&' : '?'}ping=1`;
    const response = await fetchImpl(target, { signal: controller.signal, cache: 'no-store', redirect: 'follow' });
    let body = '';
    try { body = (await response.text()).slice(0, 120); } catch {}
    const tivoraPing = /"relay"\s*:/.test(body);
    return { ok: response.status === 200 && (tivoraPing || !url.includes('{url}')), status: response.status, ms: Date.now() - started };
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - started, error: String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

// Uji semua relay bersamaan. Dipakai tombol "Periksa relay" — bukan untuk probe
// status kanal, jadi tidak memakai kuota segmen video.
export async function probeRelayPool({ fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const entries = relayEntries();
  const results = await Promise.all(entries.map(async entry => {
    const result = await pingRelay(entry.url, fetchImpl, timeoutMs);
    return { ...entry, ...result };
  }));
  const okCount = results.filter(item => item.ok).length;
  return { okCount, total: results.length, entries: results };
}
