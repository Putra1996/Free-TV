# Audit teknis menyeluruh — server, fitur, situs (Desember 2026)

Status: empat optimasi diterapkan (kompresi aset Node, header cache/keamanan Vercel, endpoint kesehatan edge, berkas PWA/SEO), satu dependensi mati dibuang. Sisa temuan dicatat sebagai rekomendasi dengan alasan teknisnya.
Tanggal ukur: 2026-12-09 (UTC) · build `vite` + `rolldown` lokal, bundel `dist/` sama dengan yang diunggah ke Vercel/Pages.

## 1. Ringkasan

| Area | Kondisi sebelum audit | Setelah perbaikan |
|---|---|---|
| Aset statis di Docker/PM2 | Dikirim **tanpa kompresi** (express.static) | gzip: JS 127,7 kB → **40,6 kB**, CSS 141,6 kB → **28,6 kB**, JSON katalog 145 kB → **19,9 kB** |
| Header cache di Vercel | Tidak ada konfigurasi `headers`; aset ber-hash & katalog 1,2 MB direvalidasi setiap kunjungan | Aset `immutable` 1 tahun, font 30 hari, gambar 7 hari, katalog **stale-while-revalidate** 1 jam/1 hari |
| Header keamanan di Vercel | Tidak ada (hanya server Node yang punya) | `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` untuk semua respons |
| Endpoint kesehatan | `/api/health` hanya ada di server Node; di Vercel **404** | `api/health.js` (edge) membalas JSON siap dipantau |
| PWA & SEO | Tidak ada manifest, `robots.txt`, `sitemap.xml`, meta berbagi | Semua ditambahkan; aplikasi bisa dipasang (standalone) |
| Dependensi | `cors` terpasang tetapi tidak pernah diimpor | dihapus |
| Bundel eager | 142,7 kB gzip dari anggaran 144 kB | tidak berubah — tapi kini ada catatan risiko (bagian 5) |

`npm test`: **301/301 lulus** (294 tes lama + 7 tes baru di `tests/unit/http-delivery.test.mjs`). `npm run audit:dom`: shell 542 elemen dari batas 560.

## 2. Metode

1. **Ukur, bukan tebak.** Ukuran gzip dihitung langsung dari `dist/` (level 9) dan dari respons HTTP nyata (`curl -H 'Accept-Encoding: gzip'` ke server produksi lokal).
2. **Uji perilaku.** `tests/unit/http-delivery.test.mjs` menjalankan `createApplication()` + `attachStaticServing()` di port acak, lalu memeriksa header `Content-Encoding`, `Vary`, isi hasil dekompresi (harus identik byte-per-byte), `Cache-Control`, manifest, dan handler edge.
3. **Baca kode jalur produksi**: `server.js`, `api/relay.js`, `worker/index.js`, `vite.config.js`, `vercel.json`, `src/lib/library.js`.

## 3. Server

### 3.1 Kompresi aset statis (diterapkan)

`express.static` tidak pernah mengompresi. Vercel/Brotli menyembunyikan masalah ini di domain publik, tetapi jalur **Docker/PM2/VPS** (`NODE_ENV=production npm start`) mengirim berkas mentah.

Middleware `compression` dipasang untuk semua jalur **kecuali `/api`** (JSON API sudah digzip sendiri oleh `compressJson`, dan aliran media tidak boleh dibungkus), dengan ambang 1 kB.

| Berkas | Tanpa gzip | gzip | Hemat |
|---|---:|---:|---:|
| `assets/index-*.js` | 127.670 B | 40.624 B | **68%** |
| `assets/index-*.css` | 141.600 B | 28.598 B | **80%** |
| `katalog/utama.json` | 145 kB | 19,9 kB | **86%** |
| Halaman HTML | ~2,5 kB | 649 B | **74%** |

Untuk kunjungan pertama (9 playlist preset = 1.142 kB JSON), jalur Node kini mengirim **±206 kB** alih-alih 1,1 MB.

### 3.2 Header cache & keamanan Vercel (diterapkan)

Sebelumnya `vercel.json` hanya berisi `buildCommand` dan `outputDirectory`. Artinya aset ber-hash pun memakai header default (`max-age=0, must-revalidate`) dan katalog 1,2 MB ikut direvalidasi.

| Rute | Header sekarang | Alasan |
|---|---|---|
| `/assets/(.*)` | `public, max-age=31536000, immutable` | nama berkas berisi hash konten |
| `/fonts/(.*)` | `public, max-age=2592000` | jarang berubah |
| `/images/(.*)` | `public, max-age=604800` | idem |
| `/katalog/(.*)` | `public, max-age=3600, stale-while-revalidate=86400` | katalog berubah tiap deploy; SWR membuat kunjungan berulang instan tanpa menyajikan data basi lebih dari 1 jam |
| `/(.*)` | nosniff, `no-referrer`, `Permissions-Policy` | sama dengan server Node, sekarang konsisten di semua deployment |

Aturan *catch-all* sengaja **tidak** menetapkan `Cache-Control` agar tidak menimpa aturan aset di atas — diuji oleh tes.

### 3.3 Endpoint kesehatan (diterapkan)

- Node: `GET /api/health` → `{ok, app, version, transcoding}` (sudah ada).
- Vercel: `api/health.js` (runtime edge) → `{ok, app, version, runtime, relay, time}`, `Cache-Control: no-store`, `OPTIONS`/`HEAD` didukung, metode lain `405`.

Tanpa ini pemantau uptime menerima 404 dan tidak bisa membedakan "situs mati" dari "endpoint tidak ada".

### 3.4 Yang sudah baik dan tidak diubah

- **Relay Vercel hemat kuota**: permintaan ke port yang didukung Cloudflare dialihkan `307` ke Worker; proxi lokal hanya untuk port tak didukung (`:8000`) atau `?proxy=1`.
- **Timeout & redirect wajar**: 14 s batas upstream, maksimum 5 redirect, `Range` diteruskan, `206/Content-Range` dipulihkan, segmen HLS di-cache 30 s di Worker.
- **Pembatasan SSRF**: `lib/upstream.mjs` menolak alamat privat/loopback/link-local, plus daftar host statis tidak aman.
- **Rate limit**: 600 permintaan POST per menit per IP + `Retry-After`, pembersihan peta IP agar tidak bocor memori.
- **Cache-Control relay benar**: manifest `no-store` (jangan pernah basi untuk siaran langsung), hanya segmen yang boleh singgah 30 s.

### 3.5 Risiko yang dilaporkan (tidak diubah)

1. **Relay bersifat terbuka.** Siapa pun boleh memakai `/api/relay?url=…` selama targetnya alamat publik. Membatasi dengan `Origin`/`Referer` akan memutus pemakaian wajar (Cast, webview TV) — jadi lebih tepat dijaga lewat kuota Worker/limit Vercel, bukan daftar host.
2. **Kuota Worker harian** adalah batas keras; bila habis, klien jatuh ke Vercel (`?proxy=1`) dengan biaya fungsi naik.
3. **Tidak ada CI**: tidak ada `.github/workflows`, jadi `npm test` hanya berjalan manual sebelum PR.

## 4. Fitur

| Fitur | Hasil audit |
|---|---|
| Pemutar (HLS/DASH/MPEG-TS) + failover server cadangan | Baik; chunk `hls` 180 kB, `shaka` 214 kB, `mpegts` 62 kB **tidak** dipreload — diperiksa ulang di `dist/index.html` |
| Pustaka & penyimpanan | Ringkasan kanal disimpan terkompresi per-field; kegagalan kuota `localStorage` ditangani (`setStorageError`) — tidak ada risiko crash |
| Kesehatan kanal & audit bawaan | Menggunakan relay latar belakang, tidak memanggil fungsi Vercel (hemat) |
| Aksesibilitas dialog | Focus trap, pemulihan fokus, tombol `Esc`, hanya dialog terdepan yang aktif — sudah benar |
| Ketahanan render | `RootErrorBoundary` menangkap error dan menampilkan pemulihan, bukan layar putih |
| PWA (baru) | `public/manifest.webmanifest`: standalone, `theme_color`, ikon SVG, `start_url`/`scope` relatif agar tetap sah di Pages maupun Vercel |
| SEO (baru) | `robots.txt` (izinkan publik, larang `/api/`), `sitemap.xml` (Vercel + Pages), meta `og:*`/`twitter:card`/`color-scheme` |

Catatan: meta OG sengaja **tanpa** `og:image` karena satu-satunya gambar besar (`fjord-hero.jpg`, 181 kB) tidak boleh dirujuk dari HTML (aturan performa yang diuji di `deep-audit.test.mjs`).

## 5. Situs (bundel & render)

| Berkas eager | gzip |
|---|---:|
| `react-vendor` | 63,4 kB |
| `index` (App + lib inti) | 39,5 kB |
| `https-relay` | 28,8 kB |
| `icons` | 10,6 kB |
| `rolldown-runtime` | 0,4 kB |
| **Total JS eager** | **142,7 kB** (anggaran 144 kB, sisa **1,3 kB**) |
| CSS | 27,6 kB |

- **Sisa anggaran hanya 1,3 kB** — setiap penambahan kecil ke `App.jsx` bisa menggagalkan tes anggaran. Rekomendasi: ubah ambang waspada di `tests/unit/web-vitals.test.mjs` menjadi peringatan pada 95% (137 kB) supaya regresi terlihat sebelum tes merah.
- **`https-relay` masih eager** karena `src/lib/library.js` memakainya untuk sinkronisasi playlist. Memindahkannya ke `import()` akan menghemat ±29 kB, tetapi menyentuh jalur pemutaran + probe kesehatan (risiko regresi lebih besar daripada manfaatnya untuk saat ini).
- Font: 10 `@font-face` (5 bobot × 2 keluarga), total 166 kB, `font-display: swap` dan `unicode-range` sudah benar; hanya bobot yang dipakai yang diunduh, dan cache 30 hari.
- Katalog: 11 JSON = 1.216 kB mentah / **218 kB gzip**; kunjungan pertama memuat 9 preset (1.142 kB / 206 kB gzip). Format yang lebih rapat (dictionary-encoded) bisa memotong ±40%, tetapi harus diubah serentak di `build-catalog-json.mjs`, `library.js`, dan tes — belum dilakukan.

## 6. Perubahan berkas

| Berkas | Perubahan |
|---|---|
| `server.js` | middleware `compression` untuk non-`/api`; `attachStaticServing()` diekstrak agar bisa diuji |
| `vercel.json` | blok `headers` (cache aset/katalog + keamanan) |
| `api/health.js` | endpoint kesehatan edge baru |
| `public/manifest.webmanifest`, `public/robots.txt`, `public/sitemap.xml` | baru |
| `index.html` | tautan manifest + meta `color-scheme`/OG/Twitter |
| `vite.config.js` | menulis ulang tautan manifest untuk build statis |
| `package.json` | `compression` ditambah, `cors` (tak terpakai) dihapus |
| `tests/unit/http-delivery.test.mjs` | 7 tes: gzip nyata, cache, header Vercel, health, robots/sitemap, manifest, meta |

## 7. Verifikasi

```bash
npm run build            # dist + pages-bundle + katalog JSON
npm test                 # 301/301 lulus
npm run audit:dom        # shell 542 (≤560), kartu 14/13/21/22
npm run audit:playability# 5.227 kanal: 0 temuan pemblokir

# bukti kompresi nyata (server produksi lokal)
NODE_ENV=production PORT=3100 node server.js &
curl -s -o /dev/null -w '%{size_download}\n' -H 'Accept-Encoding: gzip' localhost:3100/assets/index-*.js
```
