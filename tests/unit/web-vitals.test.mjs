import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const require_gzip = file => zlib.gzipSync(fs.readFileSync(file)).byteLength;

const app = read('src/App.jsx');
const card = read('src/components/ChannelCard.jsx');
const css = read('src/styles.css');
const fontsCss = read('public/fonts/fonts.css');

const CARD_BOX_HEIGHT = 167; // 103 art + 62 details + 2 border (>= 601px)

test('CLS: skeleton menempati tinggi kartu asli persis di setiap ukuran layar', () => {
  const skeleton = /\.skeleton-card \{\s*height: var\(--card-h\);/.exec(css);
  assert.ok(skeleton, 'skeleton memakai tinggi kartu bersama (--card-h)');
  assert.match(css, /:root \{[^}]*--card-h: 167px;/, 'tinggi dasar kartu 167px (desktop)');
  assert.match(css, /\.channel-card \{\s*content-visibility: auto;\s*contain-intrinsic-size: auto var\(--card-h\);/, 'tinggi intrinsik mengikuti --card-h');
  assert.match(css, /\.list-view \.skeleton-card \{ height: 76px; \}/, 'skeleton mode daftar ikut tinggi baris daftar');
  assert.match(css, /\.list-view \.channel-card \{\s*contain-intrinsic-size: auto 76px;/, 'mode daftar memakai tinggi baris 76px');
  const intrinsicValues = [...css.matchAll(/contain-intrinsic-size:\s*([^;]+);/g)].map(match => match[1].trim());
  assert.ok(intrinsicValues.length >= 3, 'kartu memakai containment hemat RAM');
  for (const value of intrinsicValues) {
    assert.equal(/^auto (\d+px|var\(--card-h\))$/.test(value), true, `nilai contain-intrinsic-size harus "auto <tinggi>" agar tidak melompat: ${value}`);
  }
  assert.equal(/contain-intrinsic-size:\s*208px/.test(css), false, 'tinggi intrinsik 208px yang salah sudah dihapus');
  assert.equal(/contain-intrinsic-size: auto 167px/.test(css), false, 'tidak ada lagi tinggi kartu yang dipatok (harus lewat --card-h)');
});

test('CLS: tinggi kartu mengikuti breakpoint ponsel, tablet, dan layar besar', () => {
  const breakpoint = (query) => {
    const start = css.indexOf(`@media (${query})`);
    assert.notEqual(start, -1, `media query ${query} ada`);
    const block = css.slice(start, css.indexOf('\n}', start));
    return block;
  };
  const large = breakpoint('min-width: 1700px');
  assert.match(large, /:root \{[^}]*--card-h: 189px;/, 'layar >= 1700px: art 125px -> kartu 189px');
  const laptop = breakpoint('max-width: 1350px');
  assert.match(laptop, /:root \{[^}]*--card-h: 162px;/, 'tablet/laptop <= 1350px: art 98px -> kartu 162px');
  const phone = breakpoint('max-width: 600px');
  assert.match(phone, /:root \{[^}]*--card-h: 167px;/, 'ponsel (Android & iPhone) <= 600px: art 104px -> kartu 167px');
  assert.match(phone, /\.channel-art \{ height: 104px; \}/, 'art ponsel 104px');
  assert.match(phone, /\.channel-details \{ padding: 12px; \}/, 'detail ponsel 12px');
  // 104 (art) + 24 (padding) + 18 (nama) + 5 (jarak) + 14 (meta) + 2 (border) = 167
  assert.equal(104 + 24 + 18 + 5 + 14 + 2, CARD_BOX_HEIGHT, 'aritmetika tinggi kartu ponsel konsisten');
});

test('Mobile: pengaman CLS/INP tidak ditimpa aturan media query lain', () => {
  for (const selector of ['.home-quick-actions {', '.status-pill > em {', '.skeleton-card {']) {
    const mediaOverrides = [...css.matchAll(/@media[^{]+\{([\s\S]*?)\n\}/g)]
      .filter(match => match[1].includes(selector));
    assert.equal(mediaOverrides.length, 0, `${selector} tidak boleh dideklarasikan ulang di media query`);
  }
  assert.match(css, /@media \(max-width: 600px\) \{\s*input:focus,\s*textarea:focus,\s*select:focus \{ font-size: 16px; \}/,
    'iOS: input < 16px memicu auto-zoom yang menggeser tata letak, jadi dinaikkan saat fokus');
});

test('CLS: bar filter status sudah menempati ruangnya sejak paint pertama', () => {
  assert.match(app, /const statusToolbar = \(library\.loading \|\| baseChannels\.length > 0\) && \(/,
    'toolbar status harus dirender juga saat katalog masih dimuat');
  assert.equal(/const statusToolbar = !library\.loading &&/.test(app), false, 'toolbar tidak boleh muncul tiba-tiba setelah loading');
  assert.match(app, /Semua <em>\{library\.loading \? '0' : categoryMatched\.length\}<\/em>/, 'hitungan punya placeholder saat loading');
  assert.match(css, /\.status-pill > em \{[^}]*min-width: 2\.6ch;[^}]*text-align: center;/, 'lebar angka dipatok supaya baris pil tidak membungkus ulang');
});

test('CLS: baris aksi cepat beranda tidak membungkus saat nama channel menyusul', () => {
  const rule = /\.home-quick-actions \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'aturan .home-quick-actions harus ada');
  assert.match(rule[1], /flex-wrap: nowrap;/, 'baris aksi cepat tetap satu baris');
  assert.match(rule[1], /min-height: 35px;/, 'tinggi baris dipatok setinggi tombol compact');
  assert.match(rule[1], /overflow-x: auto;/, 'tombol tambahan bisa digeser, bukan turun baris');
  assert.match(css, /\.home-quick-actions \.button-compact > span \{[^}]*max-width: 16ch;[^}]*text-overflow: ellipsis;/, 'label panjang dipotong supaya lebarnya stabil');
});

test('INP: filter memakai nilai tertunda dan indeks pencarian yang di-cache', () => {
  assert.match(app, /useDeferredValue/, 'query pencarian harus ditunda agar input tetap responsif');
  assert.match(app, /const deferredQuery = useDeferredValue\(query\);/, 'nilai tertunda dipakai untuk filter');
  assert.match(app, /const searchIndex = useMemo\(\(\) => \{/, 'indeks pencarian dibangun sekali per katalog');
  assert.match(app, /normalized: normalizeProgrammeSearch\(text\)/, 'bentuk tanpa aksen dihitung sekali per channel');
  const filterBlock = /const categoryMatched = useMemo\(\(\) => \{([\s\S]*?)\n  \}, \[/.exec(app);
  assert.ok(filterBlock, 'blok categoryMatched ditemukan');
  assert.equal(filterBlock[1].includes('normalizeProgrammeSearch(haystack)'), false,
    'tidak boleh menormalkan haystack tiap ketikan');
  assert.equal(filterBlock[1].includes('const safeGroup'), false, 'haystack tidak lagi dibangun di dalam filter');
  assert.match(app, /searchIndex\?\.get\(channel\.id\)/, 'filter memakai indeks yang sudah jadi');
  const transitions = app.match(/startTransition\(/g) || [];
  assert.ok(transitions.length >= 4, `filter berat harus dibungkus startTransition (ditemukan ${transitions.length})`);
});

test('INP: navigasi panah pada grid tidak menata ulang gaya tiap tombol', () => {
  const nav = /export function navigateChannelGrid\(event\) \{([\s\S]*?)\n\}/.exec(card);
  assert.ok(nav, 'navigateChannelGrid ada');
  const body = nav[1];
  const styleReads = body.match(/getComputedStyle\(/g) || [];
  assert.equal(styleReads.length, 1, 'getComputedStyle hanya dipakai saat cache kolom kosong');
  assert.match(body, /if \(!cache\.columns\) cache\.columns = /, 'jumlah kolom disimpan di cache per grid');
  assert.match(body, /cache\.width !== width/, 'cache kolom dibuang hanya saat lebar grid berubah');
  assert.match(body, /__channelNavCache/, 'cache menempel pada elemen grid');
  assert.match(body, /if \(!cache\.buttons \|\| cache\.size !== grid\.childElementCount\)/, 'daftar tombol dibangun ulang hanya saat isi grid berubah');
});

test('Font: subset woff2 valid, format benar, dan muatannya ringan', () => {
  const faces = [...fontsCss.matchAll(/@font-face \{([\s\S]*?)\}/g)].map(match => match[1]);
  assert.equal(faces.length, 10, '10 varian font tetap tersedia');
  for (const face of faces) {
    assert.match(face, /src: url\(\.\/font-\d\.woff2\) format\('woff2'\);/, 'format file woff2 harus dideklarasikan sebagai woff2');
    assert.equal(face.includes("format('truetype')"), false, 'label truetype pada file woff2 sudah dihapus');
    assert.match(face, /unicode-range: U\+0000-00FF/, 'unicode-range membatasi cakupan subset');
  }
  const files = fs.readdirSync(path.join(root, 'public/fonts')).filter(name => name.endsWith('.woff2'));
  assert.equal(files.length, 10, '10 berkas font');
  let total = 0;
  for (const file of files) {
    const bytes = fs.statSync(path.join(root, 'public/fonts', file)).size;
    total += bytes;
    assert.ok(bytes < 26 * 1024, `${file} harus berupa subset ringan (< 26 KB), got ${(bytes / 1024).toFixed(1)} KB`);
    const head = fs.readFileSync(path.join(root, 'public/fonts', file)).subarray(0, 4).toString('latin1');
    assert.equal(head, 'wOF2', `${file} harus benar-benar woff2`);
  }
  assert.ok(total < 220 * 1024, `total muatan font turun drastis, got ${(total / 1024).toFixed(1)} KB`);
});

test('Bundle: panduan bantuan tidak lagi membebani bundel eager', () => {
  assert.match(app, /const HelpDialog = lazy\(\(\) => import\('\.\/components\/HelpDialog\.jsx'\)\);/, 'panduan dimuat malas');
  assert.match(app, /<Suspense fallback=\{null\}><HelpDialog onClose=\{\(\) => setHelpOpen\(false\)\} \/><\/Suspense>/, 'panduan dirender di dalam Suspense');
  assert.equal(app.includes('Minimalis di luar, bertenaga di dalam.'), false, 'teks panduan pindah ke komponen lazy');
  const dialog = read('src/components/HelpDialog.jsx');
  assert.match(dialog, /Siap menonton/, 'isi panduan utuh di komponen lazy');
  const assets = path.join(root, 'pages-bundle/assets');
  const eager = fs.readdirSync(assets).filter(name => /^(?:index|react-vendor|icons|rolldown-runtime)-.*\.js$/.test(name));
  const lazyDialog = fs.readdirSync(assets).filter(name => /^HelpDialog-.*\.js$/.test(name));
  assert.ok(lazyDialog.length === 1, 'chunk panduan terpisah dari bundel eager');
  assert.ok(eager.length >= 3, 'chunk eager inti tetap ada');
});

test('INP: kotak pencarian terisolasi, katalog diperbarui sebagai transisi', () => {
  assert.match(app, /const SearchField = memo\(function SearchField\(\{ initialQuery, onQuery, inputRef \}\)/,
    'input pencarian punya komponen sendiri yang di-memo');
  assert.match(app, /const \[value, setValue\] = useState\(initialQuery\);/, 'nilai input disimpan lokal supaya ketikan langsung tampil');
  assert.match(app, /const update = next => \{ setValue\(next\); onQuery\(next\); \}/, 'draft diperbarui segera, katalog menyusul');
  assert.match(app, /const handleQueryChange = useCallback\(next => \{\s*startTransition\(\(\) => \{/,
    'perubahan query katalog dijalankan di startTransition');
  assert.match(app, /<SearchField initialQuery=\{query\} inputRef=\{searchRef\} onQuery=\{handleQueryChange\} \/>/,
    'topbar memakai SearchField');
  assert.equal(app.includes("onChange={event => {\n              setQuery(event.target.value);"), false,
    'input tidak lagi menulis state katalog secara langsung');
});

test('INP: grid channel di-memo sehingga ganti channel tidak merender ulang semua kartu', () => {
  assert.match(app, /const ChannelGrid = memo\(function ChannelGrid\(\{ channels, home, listView, loading, favoriteSet, statuses, showQuality, historyMode/, 'grid dipisah dan di-memo');
  assert.match(app, /const visibleCards = useMemo\(\(\) => \{/, 'potongan kartu yang tampil di-memo');
  assert.match(app, /<ChannelGrid\s+channels=\{visibleCards\}/, 'grid memakai potongan yang stabil');
  assert.match(app, /const programmesFor = useCallback\(channel => \{/, 'jadwal per channel memakai cache');
  assert.match(app, /if \(cache\.key !== key \|\| cache\.guide !== guideProgrammeMap\)/, 'cache jadwal dibuang saat filter/jam berubah');
  assert.match(card, /memo\(function ChannelCard/, 'kartu tetap memo, jadi cache di atas benar-benar menghemat render');
});

test('INP: indeks jadwal EPG dibangun bertahap, bukan satu tugas panjang', () => {
  assert.match(app, /const \[guideProgrammeMap, setGuideProgrammeMap\] = useState\(\(\) => new Map\(\)\);/, 'indeks jadwal berupa state yang diisi bertahap');
  assert.match(app, /const started = nowMs\(\);/, 'setiap potongan punya anggaran waktu');
  assert.match(app, /while \(index < catalogChannels\.length && nowMs\(\) - started < 6\)/, 'potongan berhenti setelah ~6 ms supaya aman di ponsel');
  assert.match(app, /const nowMs = \(\) => globalThis\.performance\?\.now\?\.\(\) \?\? Date\.now\(\);/, 'anggaran memakai performance.now dengan fallback');
  assert.match(app, /globalThis\.requestIdleCallback\(fn, \{ timeout: 1200 \}\)/, 'sisa pekerjaan dijadwalkan saat idle');
  assert.equal(app.includes('index + 800'), false, 'tidak lagi memakai jumlah channel tetap per potongan');
  assert.match(app, /if \(token !== guideBuildToken\.current\) return;/, 'pekerjaan lama dibatalkan bila input berubah');
});

test('Bundle: halaman Pengaturan pindah ke chunk malas dan anggaran eager tetap jujur', () => {
  assert.match(app, /const SettingsPanel = lazy\(\(\) => import\('\.\/components\/SettingsPanel\.jsx'\)\);/, 'pengaturan dimuat malas');
  assert.match(app, /<SettingsPanel\s+library=\{library\}/, 'pengaturan dirender lewat Suspense');
  const panel = read('src/components/SettingsPanel.jsx');
  assert.match(panel, /Mode warna aplikasi/, 'isi pengaturan utuh');
  assert.equal(app.includes('Mode warna aplikasi'), false, 'teks pengaturan keluar dari bundel eager');
  const html = read('dist/index.html');
  const eager = [...new Set([...html.matchAll(/<(?:script|link)[^>]*(?:src|href)="\/?assets\/([^"]+\.js)"/g)].map(match => match[1]))];
  let total = 0;
  for (const file of eager) total += require_gzip(path.join(root, 'dist/assets', file));
  // 145 KB: naik tipis untuk pemicu pemanasan jalur putar (impor malas saat
  // kartu disentuh). Mesin media tetap di luar bundel eager.
  assert.ok(total < 145 * 1024, `bundel eager sebenarnya harus < 145 KB gzip, got ${(total / 1024).toFixed(1)} KB`);
});
