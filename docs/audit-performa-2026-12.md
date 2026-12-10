# Audit performa & elemen — pembukaan aplikasi (Desember 2026)

Status: penyebab lambat saat dibuka ditemukan dan diperbaiki; audit lanjutan atas server, fitur, dan elemen antarmuka diterapkan atau dicatat.
Tanggal ukur: 2026-12-09 (UTC).

## 1. Titik awal

Laporan Lighthouse dari pengguna:

| Metrik | Nilai | Status |
|---|---:|---|
| Largest Contentful Paint (LCP) | **2,60 s** | perlu perbaikan |
| Elemen LCP | `h1` (judul hero) | — |
| Cumulative Layout Shift (CLS) | 0,00 | baik |
| Interaction to Next Paint (INP) | 24 ms | baik |

Karena CLS dan INP sudah baik, masalahnya **bukan** tata letak atau handler, melainkan **waktu sampai hero dilukis**. Elemen LCP adalah teks `h1`, jadi tidak ada gambar/CSS berat yang perlu diperbaiki — yang menahan adalah JavaScript dan pekerjaan yang berjalan sebelum paint pertama.

## 2. Diagnosis

### 2.1 Pekerjaan boot berjalan *sebelum* paint pertama

`useLibrary()` menjalankan seluruh persiapan di dalam initializer `useState(() => …)`:

1. menghapus 13 kunci `preset-pack` lama dari localStorage,
2. membaca `tivora.playlists.v1` (hingga **1,6 MB** JSON) dan mengurainya,
3. memigrasikan tiap sumber, `sanitizeStoredChannelsForStatic()`, `curateCommunitySource()`,
4. menghidrasi **±4.800 kanal** (resolusi nama stasiun, kategori, karantina).

Semua itu terjadi **sebelum React menyentuh DOM**, sehingga `h1` baru muncul setelah pekerjaan selesai. Setelah itu `useMemo` di `App` menghidrasi ulang kanal yang sama untuk peta identitas/dedup, dan 900 ms kemudian aplikasi menulis balik 1,6 MB ke localStorage — tiga beban berturut-turut tepat setelah halaman dibuka.

### 2.2 Angka pengukuran (Node, data katalog nyata 4.836 kanal)

| Tahap | Waktu |
|---|---:|
| `JSON.parse` isi localStorage (1.142 kB) | 8,2 ms |
| Hidrasi pass 1 (dingin) | **195,8 ms** |
| Hidrasi pass 2 (tanpa cache) | ±150 ms |
| Hidrasi pass 2 (dengan cache baru) | **11,4 ms** |
| `JSON.stringify` untuk menyimpan | 7,5 ms |
| Bundel eager saat itu | 142,7 kB gzip |

Di ponsel kelas menengah (CPU ±4× lebih lambat) angka tersebut setara **±800 ms–1 s pekerjaan yang menahan paint**. Ditambah unduh/parse/eksekusi JS eager (±1,2–1,5 s pada Slow 4G), hasilnya konsisten dengan LCP 2,6 s.

## 3. Perbaikan yang diterapkan

### 3.1 Boot dipindah ke belakang paint pertama (perbaikan utama)

`src/lib/library.js`:
- pekerjaan berat diekstrak ke `computeBootState()`;
- state awal kini **kosong** (`EMPTY_BOOT_STATE`, `initialized=false`, `loading=true`);
- `computeBootState()` dijalankan di `useEffect` (setelah paint) lalu diterapkan lewat `startTransition`, sehingga render kerangka bisa diinterupsi;
- kegagalan membaca localStorage ditangkap dan diganti fallback "sinkronkan preset", jadi tidak pernah berakhir layar putih.

Hasil: render pertama hanya berisi kerangka (hero, navigasi, skeleton). Pekerjaan 200 ms (desktop) / 800 ms (ponsel) kini berjalan **setelah** `h1` terlihat.

### 3.2 Cache untuk fungsi katalog yang murni

`lib/playlist.mjs` — `inferCategory`, `knownCatalogIdentity`, `resolveIndonesianStationIdentity`, `canonicalChannelBaseKey`, `stableId`, `isQuarantinedStreamUrl` kini memakai memo berbatas (`MEMO_LIMIT = 8000`, dibersihkan saat penuh agar sesi panjang tidak menahan memori).

Efek terukur: pass kedua atas 4.836 kanal turun dari ±150 ms ke **11,4 ms**. Ini yang membuat hidrasi ganda (boot + memo App) tidak lagi mahal.

### 3.3 Penyimpanan tidak lagi menulis ulang data yang sama

- Jika isi `sources` identik dengan yang baru dibaca dari localStorage, penulisan 1,6 MB dilewati (`persistedSourcesRef`). Ini kasus paling umum: kunjungan berulang.
- Saat memang perlu menulis (impor, sinkronisasi, hapus), stringify dijadwalkan `requestIdleCallback` (timeout 2 s) supaya tidak menabrak input/animation.

### 3.4 Gambar logo punya dimensi eksplisit

`ChannelLogo` kini menuliskan `width`/`height` (110×58, varian kecil 48×35). CSS sudah mematok ukuran, tetapi atribut ini membuat browser menyiapkan kotak yang benar bahkan sebelum stylesheet/gambar selesai dimuat — CLS tetap 0 dan tidak ada lompatan saat jaringan lambat.

### 3.5 Tes penjaga regresi

`tests/unit/boot-performance.test.mjs` (6 tes): melarang pekerjaan boot kembali ke initializer `useState`, memastikan `computeBootState` dijalankan dari `useEffect` + `startTransition`, memastikan jalur fallback tetap ada, memastikan memo terpasang dan tidak menyatukan kunci berbeda, mengukur lintasan kedua minimal 3× lebih cepat, dan menjaga atribut dimensi logo.

## 4. Audit elemen antarmuka

Dihitung statis dari `src/*.jsx` + `src/components/*.jsx`:

| Elemen | Sebelum | Tindakan |
|---|---:|---|
| `<button>` | 142 total, **72 tanpa `type`** (default `submit`) | semua diberi `type="button"` — hari ini aman karena hanya satu `<form>` (ImportDialog, semua tombolnya sudah bertipe), tetapi form baru akan memicu submit tak sengaja |
| `<input>` | 10, semuanya berlabel | 5 memakai `aria-label` (cari, volume, file), sisanya `<label htmlFor>`; satu input URL Cast diberi `aria-label` |
| `<a target="_blank">` | 3 | semuanya sudah `rel="noopener noreferrer"` |
| `<img>` | 1 (logo kanal) | `alt=""` dekoratif + dimensi eksplisit + `loading="lazy"` `decoding="async"` |
| Heading | `h1` per halaman, `h3` di panel | urutan wajar; kartu kanal tidak memakai heading (tidak mengotori outline) |
| Fokus & dialog | `Modal` punya focus trap, pemulihan fokus, `Esc` | tidak diubah |
| `prefers-reduced-motion` | aturan CSS sudah mematikan animasi | tidak diubah |

## 5. Audit server & fitur (ringkas, tanpa perubahan baru)

| Pemeriksaan | Hasil |
|---|---|
| `npm run audit:playability` | 5.227 kanal, **0** temuan pemblokir |
| Relay Node (`server.js`) | gzip aset statis (ronde sebelumnya), `/api/health`, rate limit 600 POST/menit/IP, header keamanan |
| Relay edge Vercel | `307` ke Worker untuk port yang didukung, timeout 14 s, `Range` diteruskan, manifest `no-store` |
| Worker Cloudflare | segmen cache 30 s, CORS + `probe=1`, redirect maksimum 5 |
| Cache header produksi | `/assets` immutable, `/katalog` SWR, font/gambar berjangka |
| Katalog & konflik identitas | 2.773 URL unik, 0 konflik |

## 6. Anggaran DOM & bundel setelah perubahan

- `npm run audit:dom`: **shell 465 elemen** (sebelumnya 542). Angka turun karena render statis sekarang mengukur **kerangka awal** (data belum dimuat) — justru yang relevan untuk paint pertama. Anggaran kartu tidak berubah: 14 (dasar), 22 (terberat), batas 15/23/560.
- Bundel eager: **143,1 kB gzip** JS (batas tes 144 kB) + 27,6 kB CSS. Sisa anggaran hanya **0,9 kB**.

## 7. Rekomendasi berikutnya (belum dikerjakan)

1. **Pecah lapisan konfigurasi relay** (`src/lib/https-relay.js`, 29,0 kB gzip) dari lapisan fetch/gateway. Tiga modul eager (`library.js`, `channel-health.js`, `use-programme-guide.js`) hanya memakai helper sinkron (kapabilitas relay, URL relay, deteksi Oxygen). Memindahkannya ke `relay-status.js` dan memuat `fetchPlaylistViaBridge`/`probeStreamViaBridge` secara dinamis akan memotong ±20% JS eager (≈100–200 ms LCP di ponsel). Belum dilakukan karena menyentuh jalur pemilihan relay yang dipakai Cast, failover, dan probe kesehatan.
2. **Naikkan ambang waspada anggaran eager** ke 95% (137 kB) agar regresi terlihat sebelum tes merah.
3. **Pertimbangkan `compression` untuk HTML inline** — tidak perlu; HTML hanya ±2,5 kB.

## 8. Cara memverifikasi

```bash
npm test                 # 307/307 lulus
npm run build            # dist + pages-bundle
npm run audit:dom        # shell 465, kartu 14/22 (≤15/≤23)
node --test tests/unit/boot-performance.test.mjs
```

Lalu jalankan Lighthouse (mode Mobile, CPU 4×) pada `https://free-tv-seven.vercel.app/`:

- **LCP** seharusnya turun dari 2,60 s mendekati waktu unduh+eksekusi JS (±1,6–1,9 s) karena tidak ada lagi pekerjaan boot sebelum paint.
- **CLS** tetap 0,00 (dimensi logo eksplisit + skeleton bertinggi tetap).
- **INP** tetap rendah; penyimpanan 1,6 MB tidak lagi berjalan di tengah interaksi.
