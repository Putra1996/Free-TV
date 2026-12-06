// Deteksi perangkat kelas bawah / TV supaya aplikasi tidak memaksa animasi,
// blur, dan bayangan berat di perangkat yang lambat. Hasilnya dipasang sebagai
// `data-perf` pada elemen <html> dan dibaca CSS.

export const PERF_STORAGE_KEY = 'tivora.perf-mode.v1';

const TV_UA_RE = /(smart-?tv|smarttv|hbbtv|netcast|webos|tizen|bravia|viera|philips|opera tv|aft[abms]|android tv|google ?tv|crkey|fire ?tv|roku|appletv|shield|hisense|skyworth|coocaa|polytron|mibox|mi ?tv)/i;

export const PERF_MODE_OPTIONS = Object.freeze([
  { id: 'auto', label: 'Otomatis (deteksi perangkat)' },
  { id: 'lite', label: 'Ringan (TV / perangkat lambat)' },
  { id: 'full', label: 'Penuh (animasi & efek)' },
]);

export function detectDeviceClass(nav = globalThis.navigator, win = globalThis) {
  const ua = String(nav?.userAgent || '');
  if (TV_UA_RE.test(ua)) return 'tv';
  const memory = Number(nav?.deviceMemory || 0);
  if (memory > 0 && memory <= 2) return 'low';
  const coarsePointer = Number(nav?.maxTouchPoints || 0) > 0
    && Boolean(win?.matchMedia?.('(hover: none)')?.matches);
  const wideScreen = Number(win?.innerWidth || 0) >= 1024;
  if (coarsePointer && wideScreen) return 'tv';
  return 'standard';
}

export function resolvePerfMode(preference = 'auto', deviceClass = 'standard') {
  if (preference === 'lite') return 'lite';
  if (preference === 'full') return 'full';
  return deviceClass === 'standard' ? 'full' : 'lite';
}

export function readPerfPreference(storage = safeStorage()) {
  try {
    const stored = storage?.getItem(PERF_STORAGE_KEY);
    return ['auto', 'lite', 'full'].includes(stored) ? stored : 'auto';
  } catch {
    return 'auto';
  }
}

export function writePerfPreference(value, storage = safeStorage()) {
  const next = ['auto', 'lite', 'full'].includes(value) ? value : 'auto';
  try { storage?.setItem(PERF_STORAGE_KEY, next); } catch {}
  return next;
}

export function applyPerfMode(mode, doc = globalThis.document) {
  if (!doc?.documentElement) return mode;
  doc.documentElement.dataset.perf = mode === 'lite' ? 'lite' : 'full';
  return mode;
}

export function currentPerfMode({ preference = readPerfPreference(), nav = globalThis.navigator, win = globalThis } = {}) {
  return resolvePerfMode(preference, detectDeviceClass(nav, win));
}

function safeStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}
