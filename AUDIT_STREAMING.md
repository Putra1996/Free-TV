# Audit streaming — Tivora 2.0

Status: fitur dan perbaikan diterapkan; batas performa perangkat/sumber tetap dicatat.
Validasi akhir: 2026-11-29T17:19:40.930Z.

## Ringkasan hasil

- Kualitas global dan per channel: Auto, 480p, 720p, 1080p, 1440p, 2160p, dan tertinggi sumber. Pengecualian per channel dapat mengikuti global kembali.
- Pergantian kualitas HLS langsung tidak mengosongkan buffer atau membuat media source baru.
- Handover, cancellation, codec cache, retensi sesi, budget CPU, buffer, retry, watchdog, dan diagnostik ditambahkan/diperbaiki.
- 65 unit/API test dan 18 browser test lulus. Integrasi FFmpeg nyata serta smoke produksi lulus.
- Perbaikan tidak berarti seluruh sumber bisa diputar tanpa buffering, terutama konversi FHD/4K di hardware terbatas.

## Cara memilih kualitas

1. Pengaturan → Kualitas streaming: pilih default.
2. Kualitas per channel: atur pengecualian atau pilih Ikuti global.
3. Terapkan ke semua: reset pengecualian dan terapkan pilihan global.
4. Saat menonton: tombol Kualitas streaming → Channel ini / Semua channel → Terapkan.
5. Adaptif aktif mempertahankan pilihan sebagai target/ceiling dan dapat menurunkan hasil sementara. Matikan untuk pilihan tetap, selama sumber dan batas server memungkinkan.
6. Resolusi pada video adalah resolusi terukur. Sumber HD tidak dijadikan 4K melalui label.

## Perbandingan dengan kriteria identik

Lingkungan: Node v22.23.1, 2 CPU, 3931 MiB, Chromium 159 headless 1440×1000. v1 berasal dari arsip awal yang tidak diubah.

Kriteria: media source baru, readyState ≥3, tidak pause, satu frame benar-benar dirender; lalu waktu media maju 0,5 detik pada source yang sama. Pengukuran satu sampel per transisi, feed live berubah; bukan benchmark statistik.

| Transisi | v1 frame awal | v2 frame awal | v1 stabil +0,5 dtk | v2 stabil +0,5 dtk | Sesi v2 dipakai ulang |
|---|---:|---:|---:|---:|---|
| Nat Geo HD · pertama | 9,08 | 7,43 | 9,64 | 7,98 | Tidak |
| CNN International · pertama | 8,18 | 4,99 | 8,78 | 5,55 | Tidak |
| Kembali ke Nat Geo HD | 7,22 | 0,96 | 7,78 | 1,52 | Ya |

Semua waktu pada tabel dalam detik. Bukti: `audit/baseline-fair.json`, `audit/after-fair.json`. Cache kembali ke channel berlaku dalam jendela retensi dan dapat dilepas jika budget dibutuhkan.

## Temuan dan tindakan

| Prioritas | Temuan | Tindakan | Lokasi kode |
|---|---|---|---|
| P1 | Kualitas belum bisa dipilih per channel | Preferensi global + pengecualian per channel, penyimpanan lokal, dan aksi eksplisit menerapkan ke semua. Nilai v1 dimigrasikan. | `lib/streaming.mjs:44` |
| P1 | Pergantian kualitas mengosongkan buffer | Setter currentLevel yang destruktif diganti nextLoadLevel. Uji browser membuktikan media source tidak dibuat ulang pada pergantian kualitas HLS native. | `src/lib/playback-engine.js:9` |
| P1 | Semua konversi video terkunci 720p | Target konversi mengikuti preferensi dan kemampuan server. Default sampai 1080p; 4K native tidak dipotong. Tidak mengiklankan resolusi yang tidak tersedia. | `lib/streaming.mjs:95` |
| P1 | Respons dan decoder lama mengganggu zapping | Generation guard, pembatalan request, debounce 180 ms, dan penghentian loader lama. Uji 50 pilihan cepat hanya membuka pilihan terakhir. | `src/lib/playback-engine.js:72` |
| P1 | Sesi tujuan hangat terhapus sebelum diambil | Handover transaksional: ambil sesi tujuan dahulu, baru lepaskan lease sebelumnya. Regresi A→B→A diuji; reuse terkonfirmasi pada sumber asli. | `src/lib/playback-engine.js:473` |
| P1 | Pembatasan proses dapat dilampaui saat startup/stop | Reservasi dihitung sebelum pekerjaan async; slot dilepas setelah proses benar-benar selesai. Owner, request ID, dan generasi dipisahkan. | `lib/session-pool.mjs:99` |
| P1 | Encoder standby bersaing dengan Full HD | Admission komputasi berbobot; standby dilepas lebih dahulu. Pada budget 2, satu FHD tidak bersaing dengan encoder standby. Ini model admission, bukan quota CPU OS. | `lib/session-pool.mjs:133` |
| P1 | Codec gagal dicoba kembali pada setiap kunjungan | Profil yang berhasil diputar diingat 24 jam. Cache tidak diisi hanya karena request berhasil atau manifest terbaca. | `src/lib/playback-client.js:23` |
| P2 | Spinner/recovery tidak selalu mencerminkan video | Watchdog dan retry dibatasi; progres waktu media menghapus overlay recovery yang tertahan jika browser tidak mengirim playing lagi. | `src/lib/playback-engine.js:418` |
| P2 | Status sumber 403/404 disamakan dengan gangguan umum | Status penting diteruskan. Akses ditolak/sumber hilang tidak memicu percobaan konversi berulang untuk melewati pembatasan. | `server.js:115` |
| P2 | Buffer dan perubahan preferensi terlalu kasar | Profil Cepat/Seimbang/Stabil, batas durasi yang benar, target payload sekitar 32 MiB, back-buffer 5 detik, dan bitrate fragmen terukur. | `lib/streaming.mjs:81` |
| P2 | Tidak ada adaptasi terhadap tekanan pemutaran | Pengamatan frame dan waktu media; batas sementara tidak mengubah pilihan tersimpan. Mode tetap tidak diturunkan otomatis. Compositor yang menjatuhkan frame tanpa keterlambatan waktu tidak cukup untuk berulang kali menurunkan konversi. | `src/lib/playback-engine.js:372` |
| P2 | Volume/mute berubah saat berganti channel | Inisialisasi audio hanya sekali per pemutar, lalu mempertahankan pengaturan pengguna. | `src/lib/playback-engine.js:50` |
| P2 | Playlist diparsing ulang saat render | Inisialisasi localStorage dibuat lazy; data rusak dinormalisasi. Sidebar pemutar dimemoisasi dan diberi pemuatan bertahap. | `src/lib/library.js:44` |
| P2 | Peringatan input controlled/uncontrolled pada impor | Pemisahan identitas elemen URL dan file. Tab-file regression test memeriksa tidak ada warning React. | `src/components/ImportDialog.jsx:54` |
| P2 | Koneksi, URL media, dan diagnostik perlu batas jelas | DNS publik dipin, keep-alive dibatasi, semua logo melewati proxy, token diverifikasi sebelum FFmpeg, serta ekspor diagnostik menyisihkan URL/token/owner ID. | `lib/upstream.mjs:20` |
| P2 | Router media berbeda antara dev dan produksi | Satu router Express untuk kedua mode, ditambah graceful shutdown dan uji build produksi. | `server.js:13` |

## Uji langsung dan batas Full HD

Sumber contoh pertama terbaca 178 channel. Nat Geo HD dan CNN International dipakai untuk uji perpindahan. Hanya dua channel tersebut yang diuji langsung secara representatif, bukan seluruh daftar.

Uji produksi tambahan pada channel yang profil codec-nya telah diverifikasi, target **1080p**, adaptif aktif, video terlihat, observasi 30 detik:

- Urutan batas hasil konversi: **1080p → 720p → 480p**.
- Pilihan tersimpan tetap **1080p**; resolusi akhir terukur **853x480**.
- Segmen akhir source yang sama: waktu media maju **3.029 detik** selama **3.030 detik** waktu dinding.
- Frame terlewat pada interval itu: **45/89**, estimasi tampil **14.5 fps**. Frame drop masih ada; ini bukan bukti rendering 30 fps tanpa gangguan.
- Diagnostik mencatat **2 kejadian buffering**, sekitar **1.70 detik**, dan **2 penyesuaian kualitas**. Status saat ekspor: **buffering**.
- Setelah pemutar ditutup: **0 sesi aktif/starting/warm/stopping** tersisa.

Bukti mentah: `audit/adaptive-production.json`, termasuk 31 sampel bertimestamp. Server, browser headless, dan otomasi berbagi lingkungan 2 CPU; jangan menggeneralisasi hasil ini sebagai performa perangkat pengguna terpisah. Rekomendasi di lingkungan kecil: Auto + Seimbang + Adaptif. Untuk kualitas tetap FHD/4K yang konsisten, utamakan sumber native/passthrough atau sediakan kapasitas encoder yang memadai.

## Matriks validasi

| Area | Hasil |
|---|---|
| Unit, API, signature, kualitas, lifecycle, budget, retry | 65 lulus |
| Browser: pustaka, kualitas global/per-channel, persistensi, import, mobile | 18 lulus |
| Native 4K | Fixture asli 3840×2160 berhasil didecode; tidak menggunakan upscale |
| Pergantian kualitas langsung | Current media source tetap sama, waktu media tetap maju, tidak membuat sesi player baru |
| Gangguan segmen/offline | Pemutaran pulih pada fixture terkontrol |
| Frame pressure | Injeksi terisolasi menguji penurunan varian tanpa menulis ulang pilihan 4K |
| Konversi FFmpeg | H.264 1920×1080 + AAC diverifikasi dengan ffprobe |
| Cleanup FFmpeg | PID berakhir dan direktori media sementara hilang |
| Produksi | HTML, asset, font, parser, router media lulus |
| Console React impor | Warning controlled/uncontrolled diperbaiki dan diuji |

Skenario injeksi menggunakan fixture lokal, tidak mengganggu penyedia TV pihak ketiga. Log lengkap: `audit/unit-test-log.txt`, `audit/browser-test-log.txt`, `audit/media-integration-test-log.txt`, `audit/production-test-log.txt`; ringkasan: `audit/validation-summary.json`.

## Batas operasional yang belum hilang

- Tidak ada jaminan semua channel bebas buffering. Provider, keyframe, jaringan, codec, perangkat, dan kapasitas server tetap menentukan.
- Konversi/render Full HD masih menunjukkan frame drop dan buffering di lab bersama 2 CPU/3931 MiB. Jangan menyatakan FHD atau 4K konversi telah lolos sertifikasi realtime berkelanjutan.
- Uji 4K adalah fixture sintetis 3840×2160, 10 fps. Ini menguji resolusi dan pemilihan varian, bukan throughput 4K siaran asli atau bukti playlist contoh menyediakan 4K.
- Cache siap pakai hanya sampai 18 detik dan bersifat best effort. Tekanan budget, perubahan kualitas, expiry, atau proses sumber yang berhenti dapat membuat cache dilepas.
- Cold start tetap variatif. Pada uji diagnostik lain, startup sempat melebihi 20 detik. Angka tabel bukan SLA atau rata-rata statistik.
- Kualitas konversi dapat turun sementara dalam mode adaptif. Pilihan tersimpan tidak berubah; tombol coba kualitas pilihan dan mode tetap tersedia.
- Batas konversi default 1080p, juga mengikuti budget komputasi. Naikkan batas hanya pada hardware yang sanggup. GPU encoding, tone mapping HDR, dan uji 4K konversi berkelanjutan belum disertakan.
- Belum diuji 24 jam, beban banyak pengguna, perangkat Android TV/iOS fisik, Safari, atau Firefox. Tidak semua 178 channel diperiksa kesehatan siarannya.
- Owner/lease bukan autentikasi akun. Deployment publik tetap membutuhkan login, TLS, kuota, isolasi FFmpeg/cgroup, dan monitoring.
- Build berhasil, dengan peringatan chunk media >500 kB. Pemutar dimuat lazy; peringatan ini belum dieliminasi.

## Konfigurasi dan reproduksi

```bash
npm ci
npm run dev
# atau produksi
npm run build
NODE_ENV=production npm start
# validasi terisolasi
npm run test:audit
# opsional, membutuhkan sumber TV eksternal
npm run audit:live
```

Default: MAX_TRANSCODE_HEIGHT=1080, MAX_TRANSCODE_SESSIONS=3, FFMPEG_THREADS=2, WARM_SESSION_MS=18000. TRANSCODE_CPU_BUDGET mengikuti CPU yang tersedia, maksimal 8 secara default. Bobot audio 0,25; video ≤720p 1; 1080p 2; 1440p 3; 2160p 4. Ini admission model, bukan pengukuran persen CPU atau quota OS.

Laporan adalah audit implementasi dan pengujian internal, bukan sertifikasi keamanan independen. Gunakan playlist yang Anda memiliki izin untuk akses. Aplikasi tidak menyediakan konten atau melewati DRM/langganan.
