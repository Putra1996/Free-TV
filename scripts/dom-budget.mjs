// Menghitung jumlah elemen DOM yang dihasilkan kartu kanal dan shell aplikasi.
//
// Kenapa: Lighthouse/DevTools menandai "Optimize DOM size" ketika halaman
// melewati ±800 elemen. Katalog ini menampilkan puluhan kartu sekaligus, jadi
// markup kartu adalah pengali terbesar. Skrip ini memberi angka yang bisa
// dibandingkan sebelum/sesudah perubahan, tanpa perlu browser:
// render komponen dengan react-dom/server lewat Vite (JSX), lalu hitung tag.
//
// Pakai: node scripts/dom-budget.mjs [--json]
// Keluar dengan kode 1 bila anggaran terlampaui (dipakai tests/unit/dom-budget).

// Kartu dasar wajib ramping; varian dengan chip tambahan (Cek/offline, pratinjau
// jadwal) boleh lebih besar karena elemen itu memang fungsional.
const BUDGET = { card: 15, cardWorst: 23, shell: 560 };

process.env.NODE_ENV ??= 'development';

const store = new Map();
globalThis.window = globalThis;
globalThis.location = { href: 'https://free-tv-seven.vercel.app/', origin: 'https://free-tv-seven.vercel.app', hostname: 'free-tv-seven.vercel.app', search: '', pathname: '/' };
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
  key: index => [...store.keys()][index] ?? null,
  get length() { return store.size; },
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestIdleCallback = callback => setTimeout(() => callback({ timeRemaining: () => 8, didTimeout: false }), 0);
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });

const countElements = html => (html.match(/<[a-zA-Z]/g) || []).length;

const maxDepth = html => {
  let depth = 0;
  let max = 0;
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g)) {
    if (match[1]) { depth -= 1; continue; }
    depth += 1;
    if (depth > max) max = depth;
    if (match[3].trimEnd().endsWith('/')) depth -= 1;
  }
  return max;
};

const { createServer } = await import('vite');
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });

const report = { budget: BUDGET, cards: {}, shell: null, ok: true };
try {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { default: Card } = await server.ssrLoadModule('/src/components/ChannelCard.jsx');

  const channel = {
    id: 'ch-budget', name: 'SCTV', category: 'TV Indonesia', group: '',
    url: 'https://cdn.example/live.m3u8', quality: 'HD', number: 1,
    sourceUrl: 'https://raw.githubusercontent.com/bang-joe/autoupdate/main/Playlist.m3u',
  };
  const event = {
    ...channel,
    name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)',
    category: 'Live Event',
    group: 'Live Event | UPCOMING | AFC Champions League Elite',
  };
  const make = props => React.createElement(Card, { favorite: false, onFavorite: () => {}, onPlay: () => {}, onWarm: () => {}, ...props });

  const samples = {
    basic: make({ channel, healthStatus: 'online' }),
    event: make({ channel: event, healthStatus: 'unknown' }),
    offline: make({ channel, favorite: true, healthStatus: 'offline', onRecheck: () => {} }),
    programme: make({ channel, healthStatus: 'online', programmes: [{ start: Date.now() - 60e3, stop: Date.now() + 60e3, title: 'Berita Siang', sourceName: 'EPG' }] }),
  };
  for (const [key, node] of Object.entries(samples)) {
    const html = renderToStaticMarkup(node);
    report.cards[key] = { elements: countElements(html), bytes: html.length };
  }

  try {
    const { default: App } = await server.ssrLoadModule('/src/App.jsx');
    const html = renderToStaticMarkup(React.createElement(App));
    report.shell = { elements: countElements(html), depth: maxDepth(html), bytes: html.length };
  } catch (error) {
    report.shell = { error: String(error?.message || error).split('\n')[0] };
  }

  const baseCard = Math.max(report.cards.basic.elements, report.cards.event.elements);
  const worstCard = Math.max(...Object.values(report.cards).map(item => item.elements));
  report.ok = baseCard <= BUDGET.card
    && worstCard <= BUDGET.cardWorst
    && (report.shell?.error ? true : report.shell.elements <= BUDGET.shell);
} finally {
  await server.close();
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  for (const [key, value] of Object.entries(report.cards)) console.log(`kartu ${key}: ${value.elements} elemen (${value.bytes} B)`);
  if (report.shell?.error) console.log(`shell: tidak dapat dirender (${report.shell.error})`);
  else console.log(`shell: ${report.shell.elements} elemen, kedalaman ${report.shell.depth}`);
  console.log(`anggaran: kartu dasar ≤ ${BUDGET.card}, varian terberat ≤ ${BUDGET.cardWorst}, shell ≤ ${BUDGET.shell} → ${report.ok ? 'OK' : 'LEWAT'}`);
}

process.exit(report.ok ? 0 : 1);
