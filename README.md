# Tivora 2.0

**TV, dengan cara Anda.** Pemutar playlist TV berbasis web, dengan kualitas global/per-channel, pemutar adaptif, dan sesi konversi yang dibatasi sumber daya. Antarmuka responsif berbahasa Indonesia; bukan APK atau produk resmi OTT Navigator.

## Pengaturan kualitas

Buka **Pengaturan → Kualitas streaming** atau tombol **Kualitas streaming** di kontrol video.

- Pilihan: **Otomatis, SD 480p, HD 720p, Full HD 1080p, QHD 1440p, 4K 2160p, tertinggi dari sumber**.
- **Kualitas default** berlaku pada channel tanpa pengecualian.
- **Kualitas per channel** mengesampingkan default. Pilih **Ikuti global** untuk menghapus pengecualian.
- **Terapkan ke semua** mengganti kualitas global dan mereset pengecualian. Dari halaman Pengaturan, penghapusan pengecualian dikonfirmasi dahulu.
- Pengaturan disimpan di browser. Skema playlist, favorit, riwayat, dan pengaturan v1 tetap dibaca pada origin yang sama.
- **Adaptif aktif:** pilihan adalah batas/preferensi. ABR memilih varian yang sesuai jaringan. Tekanan frame atau bandwidth juga dapat memberi batas sementara yang lebih rendah. Pilihan tersimpan tidak diubah.
- **Adaptif nonaktif:** memilih varian yang paling sesuai dengan target, tanpa penurunan otomatis oleh pengendali performa. Sumber, codec, dan batas konversi server tetap berlaku.

### HD/4K bukan label buatan

Resolusi aktual pada video berasal dari `videoWidth`/`videoHeight`, bukan nama channel. Memilih 4K pada sumber 720p tidak menciptakan video 4K. Jika varian target tidak tersedia, aplikasi memilih yang tersedia dan menjelaskan batasnya. Jika sumber hanya menyediakan resolusi di atas target, konversi dapat menurunkannya.

4K native atau video asli yang hanya perlu konversi audio tidak dibatasi oleh batas encoder video. **Konversi video penuh** mempunyai batas tersendiri: default maksimum 1080p, juga disesuaikan dengan anggaran komputasi server. Auto pada jalur konversi mengawali sampai 720p.

## Optimasi pemutaran

- Pemilihan channel cepat didebounce **180 ms**: hanya pilihan terakhir yang benar-benar dibuka.
- Generation guard dan AbortController mencegah respons, timer, atau error channel lama mengganggu channel baru.
- Kualitas HLS langsung diganti menggunakan `nextLoadLevel`: tidak mengosongkan buffer atau membuat pemutar baru.
- Volume dan mute dipertahankan saat berpindah channel.
- Profil codec yang pernah berhasil diingat **24 jam**; format gagal tidak dicoba ulang setiap kali kembali.
- Satu channel sebelumnya dapat tetap siap hingga **18 detik**, selama budget proses/komputasi mengizinkan. Tidak ada prefetch seluruh playlist.
- Pergantian A→B→A memakai handover lease: sesi tujuan diambil sebelum sesi sebelumnya dilepas.
- Profil buffer **Cepat / Seimbang / Lebih stabil**. Target durasi 12/24/36 detik dibatasi estimasi bitrate, dengan back-buffer 5 detik dan target payload sekitar 32 MiB. Ini bukan batas RAM absolut browser/decoder.
- Retry dengan backoff dan watchdog stall dibatasi **3 upaya dalam 60 detik**. 401/403/404 sumber tidak diperlakukan sebagai kesempatan melewati pembatasan akses.
- Penyesuaian performa memakai jendela pengamatan 6 detik, hanya saat video terlihat dan berjalan. Penurunan dibatasi, diberi cooldown, dan tidak mengubah preferensi yang disimpan. Pada konversi, frame drop juga dikaitkan dengan keterlambatan waktu media agar compositor yang membatasi FPS tidak memicu penurunan tanpa alasan.
- Profil performa sementara berlaku 2 menit di memori browser. Jika ingin mencoba kualitas pilihan lagi, gunakan **Coba kualitas pilihan lagi** atau ubah kualitas/adaptif. Kenaikan ulang kualitas konversi tidak dipaksakan berkala agar tidak menimbulkan restart encoder terus-menerus.
- Daftar channel di pemutar dimemoisasi dan dipaginasi. Playlist lokal dibaca/parsing sekali saat inisialisasi, bukan pada setiap render.

**Statistik streaming** menampilkan resolusi aktual, buffer, estimasi bandwidth, startup, buffering, frame terlewat, estimasi FPS yang ditampilkan, pemulihan, dan penggunaan sesi siap pakai. Ekspor JSON tidak memuat URL playlist, token media, atau owner/session ID. Estimasi bandwidth bukan speed test koneksi internet.

## Fitur pustaka

Impor URL HTTP/HTTPS atau file `.m3u` / `.m3u8` (maks. 8 MB), URL PHP yang menghasilkan M3U, beberapa playlist, aktif/nonaktif sumber, sinkronisasi, kategori, pencarian, favorit, riwayat, grid/daftar, fullscreen dan picture-in-picture sesuai dukungan browser.

### Jadwal dan identitas saluran

- Cari nama channel, judul acara, kategori, liga atau tim; gunakan **Cari berdasarkan** dan filter **Sedang tayang / Mendatang**. Jadwal bukan hanya olahraga. Waktu ditampilkan dalam WIB, dengan cakupan maksimal tujuh hari.
- Panduan XMLTV komunitas berasal dari [AqFad Indonesia](https://github.com/AqFad2811/epg). Aplikasi mengambil ulang setiap 30 menit saat halaman terlihat dan menyembunyikan data yang telah habis, terlalu lama di-cache, atau gagal dimuat. Sebagian channel tidak punya padanan yang aman, sehingga jadwalnya sengaja tidak ditampilkan. Program dengan waktu mulai/akhir eksplisit di playlist juga dapat ditampilkan dan diberi atribusi ke playlist.
- Jadwal komunitas bisa salah atau berubah. Kecocokan nama/provider bukan bukti isi gambar, hak siar, codec, atau ketersediaan. Status **Online** berarti sumber merespons pemeriksaan, bukan bahwa videonya telah diverifikasi.
- Tautan Dens yang sebelumnya diberi label ANTV diuji dan memperlihatkan CGTN; tautan itu diblokir, bukan dijadikan cadangan ANTV. Dua URL pembungkus yang tercantum di playlist GitHub dan mengarah ke sumber Dens tersebut juga dikarantina; relay dan browser bridge menolak manifest yang mereferensikannya. Pengganti ANTV yang bisa diputar belum terverifikasi. Halaman [ANTV resmi di Vidio](https://www.vidio.com/live/782-antv) tersedia sebagai tautan eksternal dan dapat memerlukan login atau ketentuan layanan lain.
- Konflik nama untuk URL identik ditahan di aplikasi dan dibuang dari unduhan playlist bawaan; fingerprint-nya tetap disimpan untuk melindungi playlist cache. `npm run audit:catalog` memeriksa registri setelah perubahan katalog. `npm run sync:playlists` mempertahankan salinan kurasi jika sumber mengembalikan tautan yang sudah dikarantina atau format yang tidak dapat dikurasi; label TVRI/provider yang dikenali dikoreksi di unduhan, sedangkan konflik baru dipindai dan ditahan. Pemeriksaan konservatif ini mungkin menunda pembaruan hingga ditinjau manual. Audit ini bukan pemeriksaan gambar satu per satu, dan sumber dapat berubah setelah diperiksa.

### Menonton dan remot TV

- Sentuhan pada gambar atau area di luar pemutar tidak menghentikan siaran. Gunakan tombol **Hentikan siaran** (ikon kotak), lalu **Putar siaran** untuk menyambung kembali. Menutup pemutar atau memakai timer tidur tetap mengakhiri pemutaran.
- Tombol **Layar penuh** memperbesar pemutar ke seluruh layar; jika browser menolaknya, pemutar mengisi viewport aplikasi. **Isi layar** memperbesar gambar tanpa mengubah proporsinya tetapi dapat memotong tepi; **Sesuaikan layar** menampilkan seluruh gambar.
- Di browser TV, gunakan **↑ ↓ ← →** untuk berpindah fokus dan **OK/Enter** untuk memilih. **CH+/CH−** atau **Page Up/Down** mengganti saluran, **0–9** memilih nomor, dan **Back/Escape** menutup panel, keluar dari layar penuh, atau menutup pemutar. Tombol Stop/Play dan volume yang dilaporkan browser juga didukung. Perilaku tombol tergantung browser dan sistem TV; belum diuji pada perangkat TV fisik.
- Identitas feed TVRI nasional, daerah, Sport, dan World dipisahkan berdasarkan alamat resmi. Pengalihan otomatis lebih konservatif saat identitas cadangan tidak jelas, sehingga beberapa judul mungkin tidak memiliki cadangan otomatis daripada salah pindah saluran.

Pemutaran HLS memakai hls.js; TS/FLV memakai mpegts.js; MP4/WebM memakai kemampuan browser. FFmpeg menyediakan audio AAC dan, bila diperlukan, video H.264 progresif. Rasio piksel dinormalkan tanpa mengiklankan resolusi sumber yang lebih rendah sebagai HD/4K.

## Menjalankan

Kebutuhan: **Node.js 22.12+**, npm, dan FFmpeg terbaru dengan `libx264`/AAC untuk konversi.

```bash
npm ci
npm run dev
```

Buka **http://localhost:3000**. Jangan membuka `index.html` langsung: backend diperlukan untuk playlist, proxy HTTP, dan konversi.

Debian/Ubuntu:

```bash
sudo apt-get update
sudo apt-get install ffmpeg
```

Jika FFmpeg tidak tersedia, sumber native tetap dapat diputar; sumber yang membutuhkan konversi akan menjelaskan kebutuhan FFmpeg.

### Produksi

```bash
npm ci
npm run build
NODE_ENV=production npm start
```

Dockerfile menyediakan Node dan FFmpeg:

```bash
docker build -t tivora .
docker run --rm -p 3000:3000 \
  -e STREAM_SIGNING_KEY="ganti-dengan-kunci-acak-panjang" \
  tivora
```

Jalur produksi Node/Docker mengirim aset statis dengan **gzip** (JS/CSS/HTML/JSON katalog ±3–5× lebih kecil) dan cache panjang untuk `/assets`; aliran `/api` sengaja tidak dibungkus agar segmen media tetap utuh. Pantau kesehatan proses lewat `GET /api/health` — endpoint yang sama juga tersedia di deployment Vercel (`api/health.js`, runtime edge). Rincian pengukuran ada di **[`docs/audit-teknis-2026-12.md`](docs/audit-teknis-2026-12.md)**.

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `PORT` | `3000` | HTTP aplikasi; dipakai juga untuk proxy loopback encoder |
| `NODE_ENV` | development | `production` melayani hasil build |
| `STREAM_SIGNING_KEY` | acak per proses | Kunci HMAC token media; gunakan nilai acak yang kuat |
| `FFMPEG_PATH` | `ffmpeg` | Lokasi executable |
| `FFMPEG_THREADS` | `2` | Batas thread decoder/encoder, dibatasi 1–4 |
| `MAX_TRANSCODE_SESSIONS` | `3` | Batas fisik proses, termasuk starting/stopping |
| `MAX_TRANSCODE_HEIGHT` | `1080` | Maks. encoder: 480/720/1080/1440/2160; masih tunduk pada budget komputasi |
| `TRANSCODE_CPU_BUDGET` | jumlah CPU, maks. 8 | Budget admission berbobot; bukan pengukuran persen CPU atau quota OS |
| `WARM_SESSION_MS` | `18000` | Retensi standby, 0–30000; 0 mematikan retensi |

Bobot admission: konversi audio 0,25; video hingga 720p 1; 1080p 2; 1440p 3; 2160p 4. Standby dilepas sebelum menolak pekerjaan foreground. Sesi aktif milik pemutar lain tidak dimatikan. Pada server 2 CPU, Full HD tidak dipaksa bersaing dengan encoder standby.

Untuk **konversi 4K**, diperlukan `MAX_TRANSCODE_HEIGHT=2160`, budget minimal 4, serta perangkat keras yang benar-benar sanggup. Menaikkan angka konfigurasi tidak menambah kemampuan CPU. Jalur native/passthrough lebih disarankan. GPU encoding belum disertakan.

### GitHub Pages dan Vercel

- GitHub Pages hanya menyajikan file statis; ia tidak menjalankan server proxy atau transcoding. Pada situs Pages milik proyek ini, pemutar mencoba koneksi langsung bila memungkinkan dan memakai relay produksi Vercel ketika diperlukan untuk CORS, HTTP, atau header penyedia. Relay kustom di Pengaturan didahulukan. Fork atau situs Pages lain tidak otomatis memakai relay ini.
- **Relay Vercel untuk GitHub Pages** dapat dinonaktifkan di Pengaturan, dan berlaku untuk koneksi baru. Status latar belakang di Pages diperiksa secara langsung tanpa memanggil relay Vercel; hasil yang tidak dapat dipastikan ditampilkan sebagai tidak diketahui. Pemutaran, pemeriksaan channel, dan pindai yang diminta pengguna dapat memanggil relay.
- URL playlist/channel dan header yang melewati relay dikirim ke server relay. Jangan gunakan URL berisi kredensial pribadi kecuali Anda mempercayai server tersebut. Relay Vercel bersifat publik dan bukan autentikasi atau kuota per pengguna. Mematikan relay Vercel tidak mematikan jembatan publik pihak ketiga yang mungkin masih dicoba; pihak tersebut juga dapat melihat URL sumber.
- Pages tetap dapat menampilkan aplikasi bila Vercel bermasalah, tetapi sumber yang memerlukan relay Vercel **tidak** menjadi cadangan server yang independen; gunakan sumber langsung yang kompatibel atau relay/server kustom yang terpisah. Pembatasan penyedia, DRM, dan codec tetap berlaku di kedua situs. Pada pemutaran HLS bawaan perangkat, manifest yang tidak dapat dibaca aplikasi secara langsung atau lewat relay tidak selalu dapat diperiksa; identitas semua siaran tidak dapat dijamin.
- Vercel meneruskan segmen video sebagai stream, bukan menyimpannya permanen dalam memori, tetapi tiap penonton menambah permintaan dan transfer. Perhatikan terutama **Fast Origin Transfer** dan **Fast Data Transfer**, serta batas fungsi paket Anda; gunakan bitrate lebih rendah untuk mengurangi pemakaian. Angka penggunaan dapat mencakup seluruh proyek dalam tim.

### Ringan saat dibuka (RAM & CPU)

- Batch kartu pertama **24** (dari 36) dan mode ringan memakai 18; sisanya dimuat saat digulir.
- Kartu channel memakai `content-visibility: auto` — kartu di luar layar **tidak dirender** sampai mendekat, jadi DOM aktif tetap kecil meski daftar panjang.
- **Markup kartu ramping (−42% elemen)**: pil status grid, tombol putar saat hover, dan hati favorit digambar lewat pseudo-element/mask CSS, bukan `span`+`svg` per kartu — **24 → 14 elemen** per kartu dasar (1.888 → 944 B HTML). Perkiraan halaman awal 36 kartu turun **±1.406 → ±1.046 elemen**. Anggaran dijaga `npm run audit:dom` + `tests/unit/dom-budget.test.mjs`; rincian di [`docs/performa-dom-2026-12.md`](docs/performa-dom-2026-12.md).
- Panduan jadwal (EPG) yang payload-nya besar **ditunda ke `requestIdleCallback`** (fallback 1,2 detik) supaya pembukaan pertama tidak menunggu dan RAM tidak melonjak.
- Logo channel sudah `loading="lazy" decoding="async"`; mesin pemutar (hls.js, shaka, mpegts) tetap dimuat malas.
- **Katalog pra-parse**: `npm run build` (lewat `npm run catalog:json`) menulis `public/katalog/<slug>.json` di samping M3U. Di hosting statis aplikasi membaca JSON itu lebih dulu, sehingga browser tidak perlu memanggil `parseM3U()` untuk ±3.300 channel preset: **±236 ms → ±8 ms** di desktop (31×) dan jauh lebih terasa di ponsel. M3U tetap dipakai sebagai fallback, dan sinkron manual (`fresh`) tetap membaca M3U terbaru. Ada tes yang gagal bila JSON lupa diperbarui.
- **Probe hemat di ponsel**: maksimal 14 channel (desktop 28), probe pertama ditunda 1,2 detik, dan hasil probe digabung per ±300 ms supaya tidak memicu 20+ render ulang katalog. Pada jaringan 2G / mode hemat data, probe jaringan dilewati dan status memakai cache/preflight.
- **Jam halaman dikasar**: label "sedang tayang" memakai jam 3 menit, dan di ponsel jam halaman berdetak 60 detik (bukan 30) — katalog 5.000 channel tidak lagi dibangun ulang tiap setengah menit saat menggulir.
- Penyimpanan playlist ke `localStorage` ditunda ~0,9 detik, jadi sinkronisasi 9 preset tidak menulis 1,6 MB berkali-kali.
- Panduan acara (halaman Live Event) dimuat malas, sehingga tidak masuk bundel awal.
- Satu build yang sama dipakai GitHub Pages dan Vercel, jadi keduanya menerima optimasi ini.

### Stabil saat dimuat (CLS) & responsif saat mengetik (INP)

- **Tidak ada ruang yang "menyusul"**: bilah filter status (Semua / Online / Offline / Pindai) sudah dirender sejak paint pertama dengan hitungan `0`, jadi grid channel tidak terdorong turun saat katalog selesai dimuat. Lebar angka dipatok (`min-width: 2.6ch`) supaya deretan pil tidak membungkus ulang.
- **Skeleton = kartu asli di semua ukuran layar**: tinggi kartu nyata disimpan di variabel `--card-h` yang mengikuti breakpoint — **167 px** (desktop), **162 px** (tablet/laptop ≤1350 px), **167 px** (ponsel ≤600 px), **189 px** (layar ≥1700 px), mode daftar 76 px. Skeleton dan `contain-intrinsic-size: auto var(--card-h)` memakai nilai yang sama, jadi tidak ada lompatan saat data masuk — berlaku untuk **Android dan iOS**, termasuk saat `content-visibility` tidak didukung (Safari lama) karena tinggi skeleton tetap eksplisit.
- **Aksi cepat beranda** tetap satu baris 35 px; label panjang dipotong elipsis dan barisnya bisa digeser mendatar, bukan turun baris ketika nama channel menyusul.
- **Font jauh lebih ringan**: 10 berkas woff2 di-subset ke Latin (16–20 KB per berkas, **±176 KB** dari sebelumnya **±627 KB**), label format diperbaiki menjadi `format('woff2')`, dan `unicode-range` dideklarasikan. Teks memakai huruf aslinya lebih cepat sehingga tidak ada reflow susulan; karakter di luar subset (mis. CJK) turun ke font sistem.
- **Mengetik tetap mulus (INP)**: kotak cari punya komponen sendiri (`SearchField`) yang menyimpan draft lokal — setiap ketikan hanya merender input itu, sedangkan katalog 5.000+ channel diperbarui sebagai `startTransition`. Indeks pencarian (haystack + bentuk tanpa aksen) dibangun **sekali per katalog** alih-alih tiap ketikan per channel, dan filter kategori/status/repositori juga berjalan di `startTransition`.
- **Ganti channel & buka pemutar tidak merender ulang kartu**: grid dipisah menjadi komponen `memo` dengan potongan daftar (`visibleCards`) dan cache jadwal per channel yang identitasnya stabil, jadi klik kartu, buka pemutar, atau ganti channel hanya menggambar bagian yang berubah.
- **Indeks jadwal (EPG) dibangun bertahap**: dulu satu tugas sinkron untuk 5.000+ channel (±200–400 ms di ponsel) yang bisa menunda ketukan keyboard; sekarang dipotong per **±6 ms** di dalam `requestIdleCallback` (fallback `setTimeout` di iOS yang belum punya `requestIdleCallback`) dan dibatalkan bila katalog berubah, sehingga ponsel kelas bawah tetap responsif.
- **iOS tanpa auto-zoom**: pada layar ≤600 px, `input`/`select`/`textarea` memakai huruf 16 px **saat fokus**. Safari iOS memperbesar halaman bila input berhuruf <16 px, dan zoom itu menggeser tata letak (menambah CLS) serta terasa sebagai jeda saat mulai mengetik.
- **Navigasi panah pada grid** menyimpan daftar tombol dan jumlah kolom per grid (`__channelNavCache`); `getComputedStyle` tidak lagi dipanggil pada setiap tombol panah.
- Semua optimasi di bagian ini memakai CSS/JS yang sama untuk desktop maupun ponsel (Android & iOS); tidak ada jalur khusus per platform selain pengaman iOS di atas.
- **Halaman Pengaturan & panduan** dipindah ke chunk malas (`SettingsPanel`, `HelpDialog`). Anggaran eager kini diuji dari **graph nyata** (entry + semua `modulepreload` di `dist/index.html`), bukan dari pola nama berkas: **±139,9 KB gzip** (batas 144 KB).

### Live Event: multi-sumber, kompetisi, failover

- Halaman **Live Event** menggabungkan listing dari **Bone TV, Goblog TV, Geulis TV**, sumber komunitas Xoilac, dan kanal olahraga katalog; filter **Kompetisi** membagi ke Bola Voli Korea (SPOTV — Megawati & Boy Arnes), Badminton, Timnas Indonesia, Liga Champions, Liga Inggris, Serie A, La Liga, Bundesliga, Liga 1, MLS, dan Liga Arab (SSC). Tab tanpa server tetap tampil dengan hitungan `0` + penjelasan.
- Listing bertanggal (`[07/12 20:45 WIB] A vs B (Server 2)`) tampil bila kickoff masih dalam jendela **7 jam sebelum s/d 7 hari sesudah**; tanggal mustahil dan listing tanpa waktu tetap disembunyikan, dan aplikasi **tidak** mengarang jam tayang.
- Server 1..N untuk pertandingan yang sama menjadi **satu grup** di pemutar, sehingga tombol server dan failover otomatis bekerja antar-repo. Nama identik tanpa tanggal/penanda server tetap **tidak** digabung.
- Rincian aturan, peta kompetisi, dan bukti verifikasi: **[`docs/live-event-2026-12.md`](docs/live-event-2026-12.md)**.

### Relay cadangan tambahan

- **Pengaturan → Jembatan HTTPS & Relay Stream → Relay cadangan tambahan**: isi hingga **3 URL https** (satu per baris). Urutan percobaan: Worker Cloudflare → relay bawaan Vercel → **relay cadangan Anda** → gateway publik.
- Mendukung URL biasa (`https://relay.contoh.com`) maupun template (`https://relay.contoh.com/play/{url}`). Header sumber (`referer`, `origin`, `ua`) tetap diteruskan.
- `deploy/relay-server.mjs` menyediakan relay mandiri berbasis Node untuk VPS/Always Free (memakai ulang `api/relay.js`, sadar `X-Forwarded-Proto`/`PUBLIC_ORIGIN`).
- Perbandingan layanan gratis Desember 2026 (termasuk layanan yang **sedang ditutup**: Deno Deploy ± April 2027, Val Town Jan 2027, Koyeb tanpa paket gratis) ada di **[`docs/relay-cadangan.md`](docs/relay-cadangan.md)**.

### Hemat relay & kelancaran streaming

- **Status channel di-cache** 4 menit (Online) / 2,5 menit (Offline). Setiap probe memakai satu permintaan relay, jadi memperpanjang cache adalah penghematan terbesar pada kuota.
- Penyegaran berkala **tidak lagi memaksa** semua channel: hanya entri yang cache-nya kedaluwarsa yang diperiksa, maksimal **16 channel** per putaran (sebelumnya 24 dengan `force`).
- **Probe latar belakang dijeda selama pemutar terbuka** sehingga bandwidth dan kuota relay sepenuhnya untuk streaming; tombol *Periksa ulang* tetap memeriksa segar saat diminta.
- Pemutaran tetap memakai jalur tercepat: langsung (tanpa relay) bila host mengizinkannya, relay Cloudflare bila perlu, Vercel sebagai cadangan.
- **Saat relay padat (banyak penonton)**: prefetch fragmen dimatikan untuk jalur relay (tidak menggandakan permintaan), segmen yang gagal dicoba ulang cepat (4×, jeda 300 ms), dan pada kualitas **Otomatis** pemutar turun satu tingkat bila bandwidth < 80% bitrate dengan buffer < 1,5 dtk. Pilihan eksplisit (mis. 720p) tidak pernah diturunkan otomatis.
- **Audit kesehatan kanal**: **Pengaturan → Audit kesehatan kanal** memeriksa setiap kanal dari perangkat Anda *sampai segmen pertama* (playlist → varian → segmen), lalu memisahkan **server sumber mati** dari **bug aplikasi** (relay 429/5xx, validasi manifest, jaringan perangkat). Hasil bisa diunduh sebagai CSV/JSON. Rincian metode, taksonomi, dan hasil uji SCTV ada di **[`docs/audit-kanal-2026-11.md`](docs/audit-kanal-2026-11.md)**; audit menyeluruh 5.227 kanal (Desember 2026) ada di **[`docs/audit-kanal-2026-12.md`](docs/audit-kanal-2026-12.md)**.
- **Segmen yang dipaku ke relay ikut diselamatkan**: playlist hasil `?rewrite=1` menempelkan URL segmen ke relay yang menulisnya. Bila relay itu (mis. Worker) kena kuota atau domainnya diblokir ISP, segmen kini dibuka kembali ke URL sumber dan dirutekan lewat relay lain — bukan langsung mati.
- **Kegagalan relay ≠ kanal Offline**: bila yang gagal adalah relay kita (429/5xx/CORS), status kanal menjadi *belum pasti*, bukan *Offline*, sehingga tidak ikut disembunyikan oleh filter "Sembunyikan saluran Offline".
- **Tetap realtime**: bila gambar tertinggal > 15 dtk dari tepi siaran (HP tertidur, tab lama, jaringan sempat padat), pemutar melompat sekali ke tepi siaran; buffer kosong dipulihkan setelah 5 dtk (sebelumnya 8 dtk). Statistik streaming menampilkan **Jarak ke siaran langsung** untuk memverifikasi.

### Mode ringan untuk TV / perangkat lambat

- Aplikasi mendeteksi TV (Tizen, webOS, Android TV, Bravia, Fire TV, Chromecast/CRKey, Hisense, Polytron, …), layar sentuh lebar, atau perangkat RAM ≤ 2 GB, lalu memasang `data-perf="lite"` pada `<html>` **sebelum render pertama**.
- Mode ringan mematikan `backdrop-filter` (blur), bayangan berat, dan seluruh animasi/transisi — biaya GPU terbesar di browser Smart TV. Spinner tetap berputar agar status memuat terbaca. Batch kartu turun dari 36 → 18 dan pemeriksaan status dari 28 → 12 channel per putaran.
- Pilihan **Pengaturan → Pemutaran → Mode tampilan**: Otomatis / Ringan / Penuh, tersimpan di `localStorage['tivora.perf-mode.v1']`.
- Preferensi sistem *kurangi gerak* (`prefers-reduced-motion`) juga dihormati tanpa perlu mengubah pengaturan.
- Logika deteksi ada di `src/lib/device-profile.js`, diuji di `tests/unit/device-profile.test.mjs`.

### Chromecast / Google Cast

- Tombol **Cast** di header pemutar mengirim siaran ke TV lewat Default Media Receiver (`CC1AD845`).
- Perangkat Cast mengambil alamat siaran **sendiri, tanpa header dari aplikasi**. Karena itu URL dibungkus relay https absolut (`…/api/relay?url=…&rewrite=1`) beserta `referer`/`origin`/`ua` bila kanal membutuhkannya. Relay yang menyuntikkan header ke CDN, dan Worker/Vercel menulis ulang playlist serta segmen agar seluruh tarikan melewati relay — tanpa ini TV hanya menampilkan logo di layar hitam.
- Kanal yang memang bisa diputar langsung (https tanpa header) dikirim apa adanya supaya hemat kuota relay.
- **Failover berlapis**: tiap kanal dicoba pada relay utama (Worker Cloudflare) lalu relay cadangan (Vercel), kemudian server kanal berikutnya. Kegagalan yang muncul *setelah* load (layar hitam) dideteksi dari status media pemutar dan langsung dialihkan ke percobaan berikutnya.
- Kanal ber-DRM (Widevine) dan kanal Oxygen terenkripsi tidak mungkin diputar TV; pemutar menampilkan alasannya, bukan layar hitam.
- Bila TV tidak mulai memutar, pemutar menunggu **20–35 detik** (menurut percobaan ke-berapa) sebelum mencoba percobaan berikutnya (relay lain → server lain → URL langsung tanpa relay). Selama receiver masih melaporkan **buffering**, percobaan tidak diputus. URL yang benar-benar dikirim serta kode kesalahan receiver tampil di **Statistik streaming → Chromecast** dan bisa disalin untuk diuji manual di browser.
- Penyusunan URL ada di `src/lib/cast-media.js`, diuji di `tests/unit/cast-media.test.mjs`. Syarat di sisi pengguna: TV dan relay harus terjangkau dari internet (bukan localhost).

#### Receiver khusus (perbaikan "TV berhenti di Default Media Receiver")

Default Media Receiver bawaan Google memakai pemutar HLS warisan (MPL) yang sering gagal pada siaran IPTV: segmen AES-128, redirect dengan URL relatif, dan manifest tak lazim. Gejalanya persis seperti di lapangan — TV menampilkan tulisan **Default Media Receiver** lalu diam. Aplikasi ini karena itu menyertakan receiver Cast sendiri:

- `public/cast-receiver.html` — Web Receiver CAF v3 (`cast-media-player`) yang memutar HLS lewat **Shaka Player**, membetulkan `contentType` (MPEG-TS/MP4/DASH tidak lagi dilaporkan sebagai HLS), menampilkan nama kanal di TV, dan mengirim status/error balik ke HP lewat namespace `urn:x-cast:com.putra.freetv`. Tambahkan `?nativeHls=1` untuk membandingkan dengan pemutar MPL.
- Alamat receiver setelah deploy: `https://free-tv-seven.vercel.app/cast-receiver.html` (Vercel) atau `https://<user>.github.io/Free-TV/public/cast-receiver.html` (GitHub Pages).
- **Aktivasi (sekali, butuh akun Google Cast Developer):** daftarkan URL di atas sebagai *Custom Receiver* di [konsol Google Cast](https://cast.google.com/publish), lalu pakai App ID-nya dengan salah satu cara:
  1. **Statistik streaming → Receiver Cast**: tempel App ID 8 karakter, klik **Aktifkan** (tersimpan di `localStorage`, halaman dimuat ulang otomatis);
  2. build dengan `VITE_CAST_RECEIVER_APP_ID=1ECEE545 npm run build`;
  3. sekali pakai lewat URL: `?castAppId=1ECEE545`.
- Tanpa App ID, tombol Cast tetap memakai Default Media Receiver (cadangan), dan bila semua percobaan gagal **sesi Cast ditutup otomatis** supaya TV tidak tertinggal di layar splash receiver — HP menampilkan petunjuk apa yang harus dilakukan.
- Satu sesi hanya memuat media **sekali**. Sebelumnya inisialisasi Cast mengikuti kanal aktif sehingga tiap ganti kanal menumpuk listener sesi dan beberapa permintaan LOAD saling membatalkan.
- Diuji di `tests/unit/cast-receiver.test.mjs`.
- Seluruh logika Cast berada di `src/lib/cast-sender.js` dan diunduh **hanya saat tombol Cast ditekan** (chunk `cast-sender`, ±5 kB / 2,2 kB gzip), jadi bundel awal pemutar tidak bertambah dan TV box/HP RAM kecil tidak membayar biaya fitur ini.

### Auto-hide bilah kontrol & daftar saluran

- Saat siaran berjalan, **bilah kontrol** (putar, volume, LIVE, kualitas, statistik, layar penuh) memudar setelah **4 detik** dan muncul lagi saat kursor bergerak, layar disentuh, atau keyboard ditekan.
- **Daftar Saluran** memakai pola sama dengan durasi **6 detik**: kolomnya melipat sehingga video memakai seluruh lebar kartu, lalu muncul lagi saat ada interaksi. Selama pengguna berfokus atau mengetik di kolom pencarian, daftar **tidak** disembunyikan. Tombol kecil **Daftar** di tepi kanan video memunculkannya kembali secara manual.
- Keduanya hanya menyembunyi saat siaran benar-benar berjalan; ketika pause, memuat, atau error, panel tetap tampil. Logika penjadwalannya ada di `src/lib/idle-hide.js` dan diuji di `tests/unit/idle-hide.test.mjs`.

### Video mengisi penuh (tanpa sisa hitam di bawah)

- Pada **kartu pemutar penuh** dan **layar penuh berbasis viewport**, tinggi video tidak lagi dibatasi oleh `max-height: calc(100dvh - 16px - 65px)`. Batas itu berasal dari kartu biasa (yang perlu menyisakan ruang header) dan dulu ikut menempel di mode penuh sehingga menyisakan ±65 px ruang hitam di bawah gambar.
- Elemen `<video>` diposisikan **absolut dengan `inset: 0`** di kedua mode tersebut, jadi tinggi 100% selalu pasti (persentase terhadap induk bertinggi otomatis pernah gagal dan membuat gambar menempel di atas). Panggung layar penuh juga dipatok `100dvh`.
- **Layar penuh perangkat (`Fullscreen API`) tidak memakai status kartu.** Batas tinggi kartu biasa (`.player-modal:not(.player-modal-expanded):not(.player-modal-viewport) .video-stage`, spesifisitas 0,4,0) dulu tetap menang saat layar penuh diminta pada `.player-layout`, sehingga panggung hanya `100dvh − 81px` — itulah pita hitam besar di bawah video meskipun mode "penuh" lain sudah benar. Blok `layar penuh` di akhir `src/styles.css` membatalkan `max-height` dengan spesifisitas setara, dan menambatkan akar layar penuh dengan `position: fixed; inset: 0` (bukan `vh`/`dvh`, yang di sebagian browser TV dihitung sebelum layar penuh aktif).
- Gambar tetap **tidak dipotong**: mode `Sesuaikan`/`16:9` memakai `object-fit: contain` di kartu penuh, sisa ruang dibagi rata sebagai letterbox, dan pemotongan hanya terjadi bila Anda memilih **Isi layar**.

### Relay Cloudflare Workers (didahulukan)

- `worker/index.js` adalah relay setara `api/relay.js` untuk Cloudflare Workers: meneruskan CORS/HTTP, menyalin header penyedia, mengikuti redirect, membuka manifest Oxygen, dan menulis ulang URI playlist HLS agar segmen tetap lewat relay.
- Deploy: `npx wrangler deploy` dengan `wrangler.toml`, atau tempel isi `worker/index.js` di editor Worker pada dashboard Cloudflare lalu **Deploy**. Uji cepat: `https://<worker>/?ping=1` harus menjawab `{"ok":true,"relay":"tivora-workers"}`.
- Urutan relay pada build milik proyek ini: **relay kustom pengguna → Cloudflare Workers (utama) → relay Vercel same-origin/Pages (cadangan)**. Sumber yang bisa diputar langsung tidak memakai relay sama sekali; hasil itu diingat per origin selama sesi, dan origin yang terblokir CORS langsung memakai relay pada permintaan berikutnya. Build Pages memasang `__TIVORA_CLOUDFLARE_RELAY__`; instance di luar `putra1996.github.io/Free-TV` dan `free-tv*.vercel.app` tidak memakai Worker ini agar kuota gratis tidak terpakai proyek lain. URL dapat diganti lewat `localStorage['tivora.cloudflare-relay-url.v1']` atau konstanta `CLOUDFLARE_RELAY_DEFAULT` di `src/lib/https-relay.js`.
- **Port non-standar tetap di Vercel.** Cloudflare hanya mem-proxy port `80, 8080, 8880, 2052, 2082, 2086, 2095` (HTTP) dan `443, 2053, 2083, 2087, 2096, 8443` (HTTPS). Sumber seperti `http://host:8000/...` otomatis diarahkan ke relay Vercel, karena Worker akan gagal dengan halaman **“Error code: 1003”**. Worker juga menjawab 403 dengan pesan jelas bila tetap diminta memanggil port tersebut, agar aplikasi dapat beralih ke relay berikutnya.
- **Paritas Vercel dengan GitHub Pages.** Build statis untuk Vercel menyisipkan `globalThis.__TIVORA_CLOUDFLARE_RELAY__ = true` di `dist/index.html` (plugin `tivora-runtime-flags` di `vite.config.js`), sehingga situs Vercel memakai urutan yang sama: **langsung tanpa relay bila sumbernya aman CORS → Cloudflare Workers → relay same-origin Vercel sebagai cadangan**. Cakupannya tetap dibatasi `hasDefaultCloudflareRelay()` (hanya host `free-tv*.vercel.app` dan build Pages pemilik), jadi fork tidak memakai kuota Worker proyek ini. Relay cadangan di Vercel selalu membawa `proxy=1` agar tidak dialihkan balik ke Worker yang sedang gagal.
- **Hemat kuota di deployment Vercel.** `api/relay.js` (runtime edge) mengalihkan permintaan yang port-nya didukung Worker ke relay Cloudflare dengan **HTTP 307**, jadi bandwidth playback tidak melewati fungsi Vercel. Pengeproxian lokal hanya terjadi bila port target tidak bisa diproxy Cloudflare (mis. `:8000`), bila deployment bukan `free-tv*.vercel.app`/tanpa variabel `TIVORA_CLOUDFLARE_RELAY`, atau saat klien mengirim `?proxy=1` — penanda bahwa klien memakai Vercel sebagai cadangan karena Worker sedang gagal. Probe status latar belakang hanya memakai jalur langsung dan Cloudflare, sehingga pemindaian channel tidak memanggil fungsi Vercel.
- Worker menolak `Origin` situs lain (kecuali ditambahkan lewat variabel `ALLOWED_ORIGINS`), host privat/loopback, dan URL yang menunjuk ke dirinya sendiri. Permintaan tanpa `Origin` (pemutar native/IPK) tetap dilayani, sehingga relay ini **bukan** autentikasi — siapa pun yang tahu URL-nya secara langsung masih dapat memakainya. Pantau kuota 100.000 permintaan/hari di dashboard Cloudflare.

## Keamanan dan privasi

- Hanya sumber HTTP/HTTPS publik; tidak menerima alamat LAN, loopback, link-local, embedded credentials, atau protokol file.
- DNS publik dicache 30 detik dan dipin pada koneksi; redirect diperiksa kembali. Socket keep-alive dibatasi.
- Proxy menggunakan token HMAC berumur 12 jam. Token bertanda tangan **bukan enkripsi** URL.
- FFmpeg hanya menerima input melalui proxy internal bertanda tangan, bukan URL arbitrer dari browser.
- Owner/lease acak dipisahkan; kontrol sesi memeriksa owner, request ID, dan generasi.
- Slot baru tidak dilepas sebelum proses lama benar-benar berhenti. Proses/temp file dibersihkan saat ditutup; idle lease berakhir sekitar 65 detik, warm job sesuai TTL, batas umur sesi 6 jam.
- Sumber, favorit, dan pengaturan browser disimpan lokal tanpa enkripsi. Jangan membagikan profil browser atau URL playlist berisi token pribadi.
- Pengambilan XMLTV menghubungi GitHub secara langsung atau melalui endpoint/relay server; pihak tersebut dapat melihat alamat IP koneksi. Kata kunci pencarian diproses lokal, tidak dikirim bersama permintaan panduan.
- **Owner token bukan autentikasi akun.** Sebelum membuka layanan ke internet, tambahkan autentikasi, TLS, kuota bandwidth/user, isolasi FFmpeg/cgroup, monitoring, dan pengujian kapasitas. Ini tetap pemutar pribadi, bukan layanan publik multi-tenant yang sudah diperkeras.

## Batas yang tetap berlaku

- Playlist pertama berisi 178 channel saat pengujian; tidak semua channel diuji ketersediaannya.
- Tautan `https://aspaltvpasti.top/tivora/get.php` mengembalikan 404 pada pemeriksaan versi awal. Minta URL yang aktif dari penyedia.
- 4K memerlukan sumber dan decoder yang mendukung. Uji 4K menggunakan fixture sintetis beresolusi asli 3840×2160, bukan bukti bahwa playlist contoh menyediakan channel 4K.
- Lingkungan audit 2 CPU/sekitar 3,9 GB merangkap server, Chromium headless, dan otomasi. Frame drop tetap teramati pada konversi/render Full HD; mode adaptif mengutamakan kelancaran dan dapat menurunkan kualitas. Jangan menganggap semua kualitas bisa bebas buffering pada semua perangkat.
- Cold start tetap bergantung keyframe, codec, server penyedia, dan koneksi. Retensi sesi membantu kunjungan ulang dalam jendelanya, bukan menjanjikan semua channel baru terbuka instan.
- Hosting statis/Vercel tidak menyediakan transcoding. Feed Oxygen SCTV yang diperiksa memakai HEVC/H.265; browser/perangkat tanpa decoder HEVC tidak dapat menampilkan gambarnya. Pindah server hanya membantu bila ada cadangan dengan codec yang didukung. Mode Audio Saja dapat dipakai bila browser mampu memutar audionya; ini bukan pengganti video.
- Belum ada pengujian perangkat Android TV/iOS fisik, Safari/Firefox, HDR tone mapping, konversi 4K realtime berkelanjutan, uji 24 jam, atau beban multi-user besar.
- Tidak menyediakan konten, menjual siaran, melewati DRM, login, pembatasan wilayah, atau langganan. Panduan XMLTV hanya mencakup sumber komunitas dan channel yang dapat dicocokkan; rekaman, casting, akun sinkron, dan APK native belum disertakan.

## Pengujian

```bash
npm ci
npm run build  # beberapa unit test memeriksa bundle dist/
npm test
npx playwright install --with-deps chromium
npm run test:media
npm run test:e2e
npm run test:production
```

`test:e2e` menyiapkan media sintetis SD/HD/FHD/4K secara lokal, lalu memeriksa kualitas aktual, persistensi, switch tanpa mengganti media source, offline/segment recovery, failover, audio saja, ekspor diagnostik, impor, sentuhan, stop/play, fullscreen, kode remot, dan mobile viewport. Tidak mengandalkan server TV eksternal. Tiga tes HEVC menggunakan encoder opsional `libx265` dan dilewati bila encoder tidak ada atau browser mendukung HEVC. Tes browser berjalan satu worker agar decoding 4K dan recovery tidak saling berebut CPU. `test:media` menjalankan FFmpeg sungguhan pada fixture terisolasi dan memverifikasi codec serta cleanup.

Pengujian live terhadap deployment dan sumber eksternal adalah **opsional**, bukan bagian CI default:

```bash
npm run test:live
# Atau, untuk deployment lain: LIVE_BASE_URL=https://deployment-anda.example npm run test:live
```

Tes ini memeriksa frame dan kemajuan waktu dari siaran Trans TV asli melalui relay. Satu skenario menyuntikkan kegagalan pada server utama untuk memeriksa bahwa cadangan sungguhan mulai diputar. Tes video SCTV dilewati bila browser tidak mengiklankan dukungan HEVC; itu bukan bukti SCTV berhasil diputar. Tes ini bergantung pada jaringan, hak siar, codec, dan ketersediaan upstream; hasilnya bukan jaminan semua channel selalu aktif.

Audit live lama juga dapat dijalankan dengan `npm run audit:live`.

Perbandingan baseline memakai arsip v1 yang tidak diubah dan kriteria identik: media source baru, `readyState >= 3`, tidak pause, frame telah dirender, lalu waktu media maju 0,5 detik. Bukti tersimpan di `audit/baseline-fair.json` dan `audit/after-fair.json`. Satu sampel per transisi pada feed live; bukan SLA, rata-rata statistik, atau jaminan angka yang sama pada koneksi lain.

## Struktur penting

- `lib/streaming.mjs`: normalisasi preferensi, pemilihan varian, dan profil buffer.
- `src/lib/playback-engine.js`: lifecycle, kualitas non-destruktif, adaptive/recovery, statistik.
- `src/lib/playback-client.js`: cache token/codec/performa, API client, lease ownership.
- `lib/session-pool.mjs`: reservasi slot, admission CPU, handover, TTL, cleanup.
- `lib/transcoder.mjs`: FFmpeg, HLS atomik, progress, penghentian dan temp file.
- `lib/media-tokens.mjs` / `lib/upstream.mjs`: tanda tangan, rewriting HLS, HTTP/DNS aman.
- `server.js`: API yang sama untuk development dan production; graceful shutdown.
- `tests/`: unit, browser, fixture, integration, dan benchmark eksplisit.

## Atribusi

Ilustrasi fjord dibuat untuk UI, bukan gambar program yang sedang tayang. Ikon Lucide (ISC); font DM Sans dan Manrope (SIL OFL, lisensi di `public/fonts/`). Nama/logo channel milik pemilik masing-masing. Tanpa logo playlist, aplikasi menggunakan representasi teks sederhana.
