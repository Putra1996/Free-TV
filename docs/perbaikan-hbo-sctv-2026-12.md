# Perbaikan kanal HBO & SCTV — Desember 2026

Status: data katalog dibersihkan dan jalur pemutaran SCTV diperbaiki.
Tanggal uji: 2026-12-10 (UTC), lewat relay produksi `free-tv-seven.vercel.app/api/relay`
(`probe=1`, `rewrite=1`, `proxy=1`) dan Worker `lively-meadow-c248.puraputra04.workers.dev`
— jalur yang sama dengan pemutar.

## 1. Hasil uji per endpoint

| Endpoint | Hasil uji | Kesimpulan |
|---|---|---|
| `astatv.karaa.web.id/api/s/956.m3u8` (**HBO**) | manifest 200, 20 segmen `api/p?t=…`, satu segmen diuji 200, tidak ada `EXT-X-KEY` | **hidup, bisa diputar langsung** |
| `cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8` (**SCTV**) | 200 via relay, `MEDIA-SEQUENCE` bergerak (18412 → 18425), 20 segmen, tanpa `EXT-X-KEY` | **hidup** |
| `cdn1-reg3`, `cdn1-reg4`, `cdn3-reg2` (SCTV) | 200 via relay | hidup (tiga cadangan) |
| `cdn.useetv.com/live/{hbo,hbofam,hbohits,hbosig}` | **401** dialihkan ke halaman `ww547.useetv.com`; dua yang menjawab 200 isinya bukan manifest | **mati** |
| `delivery.tvprem.net/stream/hbo{,_family,_hits,_signature}` | 200, tetapi dialihkan ke `cdn.macan.tv/2024-08-17_03-10-18.m3u8` | **menyesatkan** — label siaran langsung, isinya satu rekaman 2024 |
| `astatv.karaa.web.id/api/s/871.m3u8` (SCTV di AstaTV) | master 720p50/360p25 valid, **tetapi** variannya memakai `SAMPLE-AES` | **jebakan DRM** — sudah dilarang tes proyek |

Kesimpulannya: HBO punya satu sumber yang benar-benar bisa diputar (AstaTV 956),
sedangkan SCTV sudah benar di sisi server (4 CDN Oxygen). Yang bermasalah adalah
**sisa entri mati di grup HBO** dan **jalur pemutaran SCTV yang membuang satu
permintaan gagal untuk setiap segmen**.

## 2. Yang diubah di katalog

### 2.1 Endpoint HBO mati/menyesatkan dikarantina

`lib/known-misleading-streams.mjs` mendapat dua aturan baru; `scripts/prune-catalog.mjs`
lalu membuang **8 entri dari 2 berkas** (4 di `geulistv.m3u`, 4 di `bonetv.m3u`):
`HBO`, `HBO Family`, `HBO HITS`, `HBO Signature` (useetv/tvprem) di masing-masing berkas.
Karena aturan ini hidup di jalur kurasi, sinkronisasi playlist berikutnya tidak akan
memasukkannya kembali.

### 2.2 HBO HD ditambahkan ke Geulis TV dan Bone TV

Sebelumnya dua repositori terbesar (1.338 + 1.252 kanal) **tidak punya satu pun HBO
yang bisa diputar** — semuanya mati, DRM, atau rekaman lama. Sekarang keduanya
memuat `HBO HD` → `astatv.karaa.web.id/api/s/956.m3u8`, sama dengan yang sudah
dipakai `utama`, `hiburan`, `olahraga`, dan `goblogtv`.

Total katalog: 5.227 → **5.221** kanal (−8 mati, +2 sumber HBO).

### 2.3 Entri DASH ber-ClearKey tidak disentuh

`HBO 1`, `HBO 2`, `HBO Boxing`, `HBO Comedy`, `HBO Latino`, dan `HBO Zone` memakai
MPD terenkripsi (`cenc`) dengan kunci ClearKey di `#KODIPROP`. Aplikasi memang
mendukung ClearKey, jadi entri ini **tidak** dibuang hanya karena "pasti mati" —
tanpa uji pemutaran di browser, klaim itu tidak bisa dibuktikan. Yang terbukti mati
(401 / rekaman lama) yang dibuang.

## 3. Perbaikan jalur pemutaran SCTV

`src/lib/https-relay.js` — `fetchResourceViaBridge`:

- Sebelumnya, origin yang **menolak** permintaan langsung dengan kode HTTP
  (mis. Oxygen membalas `500` tanpa User-Agent ExoPlayer) tidak dicatat sebagai
  "butuh relay". Akibatnya pemutar mencoba jalur langsung **lagi untuk setiap
  segmen** — 20 segmen per menit, 20 permintaan gagal per menit, masing-masing
  menambah latensi sebelum relay menjawab. Untuk siaran 3 detik/segmen ini terasa
  sebagai patah-patah dan jeda saat mulai.
- Sekarang kegagalan langsung pada host yang memang butuh header khusus
  (`requiresRelayAutoHeaders` / header kanal terkunci) mencatat origin itu sekali
  (`noteBlockedOrigin`), sehingga segmen berikutnya langsung ke relay cadangan.
- Pencatatan tetap **sesi saja** dan dibatasi 200 entri; host yang memang bisa
  langsung (mis. DensTV) tetap dicoba langsung lebih dulu — perilaku lama dan
  tes `pages-relay` yang ada tetap berlaku.

Perkiraan dampak: untuk SCTV, 1 permintaan gagal di awal siaran, bukan 20 per
menit; waktu mulai berkurang sesuai latensi satu round-trip yang tidak lagi
diulang.

## 4. Penjaga regresi

- `tests/unit/catalog-regressions.test.mjs`
  - grup HBO di 6 playlist wajib punya sumber AstaTV 956 dan **tidak** boleh
    memakai endpoint useetv/tvprem lagi;
  - SCTV wajib tetap punya ≥ 4 server Oxygen dan **tidak** boleh memakai
    `astatv/api/s/871` (SAMPLE-AES).
- `tests/unit/pages-relay.test.mjs` — host relay-only yang menolak permintaan
  langsung hanya dicoba sekali; segmen berikutnya langsung ke relay cadangan.

`npm test` → **310/310 lulus**; `npm run audit:dom` shell 465 elemen (anggaran 560);
`npm run audit:playability` 5.221 kanal dengan 0 temuan yang memblokir.

## 5. Batasan yang jujur

- Pemutaran nyata di browser tidak bisa dijalankan di lingkungan ini (Chromium
  gagal diunduh), jadi bukti di atas adalah uji manifest→segmen lewat relay yang
  sama dengan pemutar, bukan tangkapan layar pemutaran.
- `HBO 1/2/Boxing/Comedy/Latino/Zone` masih bergantung pada kunci ClearKey dari
  playlist. Kalau salah satunya gagal di perangkat Anda, itu bukan endpoint mati
  melainkan lisensi DRM — sebutkan pesan errornya agar bisa ditelusuri.
