# Laporan Audit Mendalam & Optimasi — Tivora (Free-TV v2.0.0)

Dokumen ini merangkum temuan audit menyeluruh terhadap arsitektur server, keamanan jaringan, pipeline transcoding/streaming, performa perpindahan channel (*zapping*), rendering antarmuka, serta perbaikan yang telah diimplementasikan dan diverifikasi.

---

## 1. Ringkasan Eksekutif

Audit dilakukan pada seluruh lapisan aplikasi (`server.js`, `lib/*.mjs`, `src/**`, `Dockerfile`, `vite.config.js`, dan suite pengujian). Enam kelompok masalah kritis dan hambatan performa berhasil diidentifikasi dan diperbaiki:

1. **Kesiapan Produksi & Server (VPS / Reverse Proxy / Container)**: Port loopback statis yang merusak sesi transcoding pada port dinamis, ketiadaan `TRUST_PROXY`, ketiadaan fallback saat `devDependencies` (Vite) tidak terpasang, ketidakcocokan argumen CLI dengan FFmpeg 4.x, serta absennya `HEALTHCHECK` container.
2. **Kecepatan Perpindahan Channel (*Zapping Latency*)**: Empat kali resolusi DNS berulang per perpindahan channel tanpa cache, *debounce* pemutar yang terlalu panjang, ketiadaan *prefetching* token saat *hover/focus*, segmen HLS transcoding 2 detik dengan preset lambat, serta antrean soket upstream yang sempit.
3. **Performa Bundle & Rendering Frontend**: Chunk `Player` tunggal sebesar `>616 kB` akibat impor penuh `hls.js`, komponen kartu channel & logo yang merender ulang seluruh daftar pada setiap perubahan state, serta pencarian favorit/riwayat `O(N)` berulang.
4. **Menu & Alur Penambahan Playlist**: Penambahan playlist sebelumnya terbatas pada tombol standar (URL & unggah file saja), serta sumber contoh utama (`190.60.57.58:8000`) sudah mati (`ECONNRESET`).

---

## 2. Temuan Audit & Perbaikan Detail

### A. Kesiapan Server, Reverse Proxy & Kompatibilitas FFmpeg

| Area | Temuan Audit (Sebelum) | Risiko / Dampak | Solusi yang Diterapkan (Sesudah) |
| :--- | :--- | :--- | :--- |
| **Loopback Port Dinamis** (`lib/compatibility.mjs`, `server.js`) | `validatedProxyUrl` mengunci `port = 3000` saat inisialisasi router sebelum `server.listen()`. | Jika server dijalankan pada `PORT=0` atau port dinamis PaaS/container, FFmpeg gagal mengambil stream dari `127.0.0.1:<port>`. | Menambahkan resolver `getPort` dinamis dan `service.setPort(actualPort)` tepat setelah `server.listen()` mengikat port. |
| **Kompatibilitas FFmpeg Lintas Versi** (`lib/transcoder.mjs`) | Argumen `-stats_period 5`, `force_divisible_by=2`, dan `-hls_flags temp_file` dipakai tanpa deteksi versi. | Crash seketika (`Unrecognized option 'stats_period'`) pada FFmpeg `< 4.3` (termasuk Debian LTS lama & paket installer statis). | Menambahkan deteksi kapabilitas biner (`detectFfmpegFeatures`), fallback filter `scale=w='trunc(iw/2)*2':h='trunc(ih/2)*2'`, serta resolusi biner otomatis (`FFMPEG_PATH` -> sistem -> `@ffmpeg-installer/ffmpeg`). |
| **Reverse Proxy & Rate Limit** (`server.js`) | `req.socket.remoteAddress` dipakai tanpa `trust proxy` dan batas `180 req/menit` terlalu ketat saat memuat banyak channel/logo. | Di balik Nginx/Cloudflare/Caddy, seluruh pengguna berbagi satu IP `127.0.0.1` dan terkena HTTP `429`. | Menambahkan dukungan `TRUST_PROXY`, menggunakan `req.ip`, dan menaikkan kuota menjadi `600 POST/menit` per klien dengan pembersihan memori otomatis. |
| **Mode Produksi & Static Caching** (`server.js`, `package.json`, `Dockerfile`) | `index.html` ikut ter-cache 1 jam oleh `express.static`, dan server crash jika dijalankan tanpa `NODE_ENV=production` ketika `vite` tidak diinstal (`npm ci --omit=dev`). | Klien tertahan di bundle lama setelah deploy; container produksi rentan gagal start. | Memisahkan cache header (`/assets` `1y immutable`, `/fonts` `30d`, `/images` `7d`, SPA `index.html` `no-cache`), fallback otomatis ke `dist/` bila Vite tidak tersedia, skrip `npm run start:prod`, dan `HEALTHCHECK` di `Dockerfile`. |
| **Kunci Tanda Tangan Media** (`lib/media-tokens.mjs`) | Sudah mendukung `STREAM_SIGNING_KEY` dengan HMAC-SHA256 dan `timingSafeEqual`. | Aman dari pemalsuan URL proxy (SSRF terbuka). | Dipertahankan & diverifikasi dengan pengujian integritas tanda tangan dan kadaluarsa token. |

---

### B. Optimasi Kecepatan Aplikasi & Perpindahan Channel (*Fast Zapping*)

1. **DNS Caching SSRF-Safe (`lib/upstream.mjs`)**:
   - **Masalah**: Setiap pemanggilan `POST /api/play` dan `GET /api/stream` memanggil `dns.lookup` baru ke domain upstream yang sama (hingga 4x per zapping).
   - **Perbaikan**: Cache hasil validasi alamat IP publik selama `60 detik` (maksimal 512 host) sehingga validasi keamanan SSRF tetap terjaga sambil memangkas waktu tunggu DNS menjadi `0 ms` untuk host yang sudah dikenal.
2. **HTTP/HTTPS Keep-Alive Pool Lebih Lebar (`lib/upstream.mjs`)**:
   - **Perbaikan**: Menaikkan `keepAliveMsecs` ke `15000ms`, `maxSockets` ke `16` per origin, `maxTotalSockets` ke `128`, dan `maxFreeSockets` ke `8` agar koneksi TLS tidak perlu melakukan *handshake* ulang saat mengunduh segmen `.ts` beruntun.
3. **Prefetch Token & Prewarm Tetangga Channel (`src/lib/playback-client.js`, `src/App.jsx`, `src/components/Player.jsx`, `server.js`)**:
   - Saat kursor menyentuh atau memfokuskan kartu channel (`onMouseEnter` / `onFocus`), aplikasi langsung memanaskan chunk `Player` dan mem-prefetch token `/api/play` di latar belakang dengan deduplikasi `pendingTokens`.
   - Saat menonton channel, `Player` otomatis mem-prefetch token channel **sebelumnya & berikutnya** serta memanggil endpoint baru `POST /api/play/prewarm` untuk meresolusi DNS channel sekitar terlebih dahulu.
4. **Pengurangan Debounce & Optimasi Buffer HLS (`src/lib/playback-engine.js`, `lib/streaming.mjs`)**:
   - Menurunkan `debounceMs` perpindahan channel dari `180ms` menjadi `110ms` (responsif untuk klik tunggal, tetap aman menggabungkan 50 zapping cepat).
   - Mengaktifkan `startFragPrefetch: true` dan `testBandwidth: false` pada konfigurasi `hls.js` agar fragmen video pertama langsung diunduh begitu manifest terbaca tanpa penundaan estimasi bandwidth awal.
5. **Akselerasi First-Frame Transcoding (`lib/transcoder.mjs`, `lib/compatibility.mjs`)**:
   - Mengubah preset x264 dari `superfast` ke `ultrafast` + `-tune zerolatency`, memangkas durasi segmen HLS dari `2s` ke `1s` (`-g 30 -keyint_min 30`), menurunkan `analyzeduration`/`probesize` live ke `500000`, mempercepat interval deteksi segmen siap dari `100ms` ke `50ms`, dan memperpanjang `warmTtl` sesi hangat ke `25 detik` agar kembali ke channel sebelumnya berlangsung instan.
6. **Kompresi Gzip API & Cache Logo di Memori (`server.js`)**:
   - Respons JSON berukuran `>= 1 KB` dikompresi otomatis dengan `zlib.gzipSync` (`Z_BEST_SPEED`), memangkas ukuran payload playlist ribuan channel hingga ~80%.
   - Endpoint `/api/image` kini menyimpan cache LRU terbatas di RAM (maks. 150 logo / 16 MB, TTL 30 menit) sehingga logo channel tampil seketika tanpa membebani server sumber.

---

### C. Optimasi Bundle & Rendering Frontend

- **Code Splitting & `hls.js/light` (`vite.config.js`, `src/components/Player.jsx`)**:
  - Mengganti impor penuh `hls.js` dengan `hls.js/light` (tanpa modul subtitle/EME berat yang tidak terpakai) dan memisahkan vendor chunk (`react-vendor`, `hls`, `mpegts`, `icons`).
  - Ukuran chunk `Player.js` turun drastis dari **`616.75 kB`** menjadi **`36.56 kB`** (`11.65 kB` gzip), menghilangkan seluruh peringatan ukuran bundle Vite.
- **Memoization & Struktur Data `O(1)` (`src/App.jsx`, `src/components/ChannelCard.jsx`, `src/components/ChannelLogo.jsx`)**:
  - Membungkus `ChannelCard` dan `ChannelLogo` dengan `React.memo` serta menambahkan `decoding="async"` pada gambar logo.
  - Mengganti pencarian linear `favorites.includes(...)` dan `channels.find(...)` dengan `Set` (`favoriteSet`) dan `Map` (`channelById`) berkecepatan `O(1)`.

---

### D. Menu Tambah Playlist Baru & Multi-Metode Impor

- **Menu Cepat `+ Playlist` di Topbar (`src/App.jsx`, `src/styles.css`)**:
  - Dropdown aksesibel (`aria-haspopup="menu"`, tutup otomatis saat klik di luar atau tekan `Esc`, serta pintasan keyboard **`N`**) yang tersedia dari halaman mana pun dengan 5 aksi langsung:
    1. **Dari URL playlist** (M3U, M3U8, atau endpoint PHP)
    2. **Unggah file lokal** (`.m3u`, `.m3u8`, `.txt` hingga 8 MB)
    3. **Tempel teks M3U** (salin-tempel daftar `#EXTM3U` / `#EXTINF` langsung tanpa file)
    4. **Tambah stream langsung** (input satu URL siaran HLS/TS/MP4 + nama channel + pemilihan kategori otomatis/manual)
    5. **Kelola semua playlist** (navigasi cepat ke daftar koleksi)
- **Akses Konsisten di Sidebar & Pembaruan Sumber Contoh (`lib/playlist.mjs`, `src/lib/library.js`)**:
  - Menambahkan item navigasi aksen **Tambah playlist** di bawah *Koleksi Saya* pada sidebar.
  - Mengganti sumber contoh mati (`190.60.57.58:8000`) dengan sumber publik aktif (`TV Indonesia (IPTV-Org)` & `TV Dokumenter & Berita`) serta fallback berantai otomatis pada saat inisialisasi awal (`loadDefault`).

---

## 3. Hasil Verifikasi Pengujian

Seluruh pengujian otomatis dijalankan dan lulus 100%:

- **Unit & Hardening Tests (`npm test`)**: **77 / 77 lulus** (termasuk pengujian GitHub Pages `/Free-TV/`, skenario nyata `Trans TV HD` pada Android Chrome/Safari dengan bypass CORS via Native `<video>` HLS, jembatan HTTPS playlist/shortlink/HLS segment, pelestarian referensi `loader.stats` pada `hls.js`, validasi child-variant manifest anti-positif-palsu, parser `#KODIPROP` DASH ClearKey hex & JWK, serta endpoint `POST /api/probe`).
- **Real Media Transcoding Integration (`npm run test:media`)**: **Lulus** — transcoding nyata 1920×1080 H.264 + AAC diverifikasi dengan `ffprobe`, pembersihan direktori temporer terkonfirmasi bersih, dan pembatalan pra-konversi tidak meninggalkan proses yatim (*orphan process*).
- **Production Build & Smoke Test (`npm run test:production`)**: **Lulus** dalam `~400ms` tanpa peringatan chunk, memverifikasi HTML produksi, `pages-bundle/`, aset statis, font, parser playlist, dan pelindung keamanan kompatibilitas.

---

## 4. Pembaruan Fase Lanjutan: HTTPS Relay Bridge, Parser Universal, Kategori Rapi & Status Online/Offline

1. **Penghapusan Blokir HTTP pada Halaman HTTPS (`src/lib/https-relay.js`, `src/lib/library.js`, `src/lib/playback-client.js`, `src/lib/playback-engine.js`)**:
   - Menghapus blokir keras *"Channel ini masih menggunakan HTTP sehingga diblokir keamanan HTTPS browser"* dan *"URL playlist menggunakan HTTP tidak terenkripsi yang diblokir"*.
   - Menambahkan **HTTPS Relay & CORS Bridge** bertingkat (opportunistic `https://` upgrade + multi-gateway HTTPS relay bawaan + dukungan URL Cloudflare Worker kustom di **Pengaturan**) serta `StaticBridgeHlsLoader` pada `hls.js` yang mempertahankan URL asli upstream agar segmen relatif `.ts`/`.m4s` ter-resolve akurat.
   - Menambahkan fallback proxy gambar HTTPS (`wsrv.nl`) pada `ChannelLogo.jsx` agar logo channel bertautan `http://` tetap tampil di browser HTTPS.
2. **Dukungan Playlist Multi-Format & Shortlink (`lib/playlist.mjs`, `server.js`, `lib/upstream.mjs`)**:
   - Mendukung unwrapping otomatis tautan pengalihan HTML `<meta http-equiv="refresh">` / JavaScript redirect seperti `http://rajawebtv.my.id/go/free`, panel `m3u_plus` (`http://hometv.biz.id:80/...`), dan Cloudflare Workers (`*.workers.dev`).
   - Mendukung direktif `#KODIPROP` (`manifest_type=mpd` + `license_key` ClearKey format `kid:key` hex, JSON JWK, maupun URL server lisensi) dengan pemutar MPEG-DASH (`Shaka Player` lazy-loaded), `#EXTHTTP` JSON header, `#EXTVLCOPT`, serta inline pipe header (`URL|User-Agent=...&Referer=...&Origin=...`).
   - Retry otomatis multi-User-Agent (`OTT Navigator`, `VLC`, Browser) pada `/api/playlist` serta batas redirect 10 hop.
3. **Klasifikasi Kategori Otomatis & Menu Rapi (`lib/playlist.mjs`, `src/App.jsx`)**:
   - Mengelompokkan otomatis setiap channel ke kategori yang spesifik dan rapi: **TV Indonesia** (termasuk varian sumber `(DETIK)`, `(VIDIO)`, `(DENSTV)`, dll.), **Live Event**, **Sepak Bola**, **Olahraga Voli**, **Badminton**, **Olahraga**, **Berita**, **Film**, **Hiburan**, **Dokumenter**, **Anak-anak**, **Musik**, **Religi**, **Edukasi**, dan **Dewasa**, lengkap dengan penghitung jumlah channel di tab kategori maupun navigasi sidebar.
4. **Indikator Status `Online` / `Offline` di Setiap Channel (`src/lib/channel-health.js`, `src/components/ChannelCard.jsx`, `src/components/Player.jsx`, `server.js`)**:
   - Memeriksa ketersediaan siaran di latar belakang dengan konkurensi terukur (`POST /api/probe` pada mode server & byte-peek hemat kuota pada mode statis) serta memperbarui status secara instan berdasarkan hasil pemutaran nyata.
   - Menampilkan lencana **Online** (hijau) / **Offline** (merah) di setiap kartu channel, tampilan daftar, header pemutar, dan sidebar daftar channel di pemutar, dilengkapi filter cepat **Semua / Online / Offline** dan tombol **Cek status**.

---

## 5. Audit Mendalam Fase 4: Perbaikan Channel `Online` yang Tertahan di *"Menyiapkan tontonan Anda…"* (Contoh: `Trans TV HD`)

Berdasarkan audit mendalam pada alur pemutaran Android Chrome (`putra1996.github.io/Free-TV/`) terhadap sumber seperti `Trans TV HD (720p)` (`https://live.cnbcindonesia.com/transtv/smil:transtv.smil/playlist.m3u8`), ditemukan dan diperbaiki **6 akar masalah teknis**:

1. **Bypass CORS Otomatis via Native `<video>` HLS di Android Chrome & Safari (`src/lib/playback-engine.js`, `src/lib/https-relay.js`)**:
   - *Akar masalah*: CDN TV Indonesia (`live.cnbcindonesia.com`, `medcom.id`, `streamlock.net`, `siar.us`, dll.) mengizinkan pemutaran `<video>` langsung, tetapi tidak menyertakan header `Access-Control-Allow-Origin` untuk `fetch`/`XHR` milik `hls.js`. Akibatnya `hls.js` gagal CORS lalu mencoba mengalirkan segmen video `.ts` lewat proxy teks publik hingga macet di *"Menyiapkan tontonan Anda…"*.
   - *Perbaikan*: Menerapkan **3-Stage Smart HLS Cascade**:
     - **Tahap 1**: `hls.js` langsung dengan `referrerPolicy: 'no-referrer'`.
     - **Tahap 2**: Begitu `direct fetch` manifest terdeteksi diblokir CORS pada perangkat yang mendukung Native HLS (`Android Chrome` / `iOS Safari`), mesin **langsung beralih dalam `< 200ms` ke `<video src="..." referrerPolicy="no-referrer">`** (bebas aturan CORS JavaScript & mendukung hardware decoding langsung dari CDN asli).
     - **Tahap 3**: Jika elemen `<video>` sendiri gagal, barulah otomatis jatuh ke jalur `StaticBridgeHlsLoader` relay biner HTTPS.
2. **Pemisahan Gateway Relay Biner vs Teks & Anti-Korupsi Segmen `.ts` (`src/lib/https-relay.js`)**:
   - *Akar masalah*: `corsproxy.io` (free tier) mengizinkan manifest teks `.m3u8` tetapi memblokir segmen video `.ts` (`403`), sedangkan `allorigins.win/raw` mengubah respons menjadi teks UTF-8 sehingga merusak byte sinkronisasi `0x47` MPEG-TS. Selain itu timeout berurutan (`7s + 12s + 12s + 12s = 43s`) menahan layar pemutar.
   - *Perbaikan*: Menandai `allorigins` khusus teks (`textOnly: true`), memprioritaskan relay bersih biner (`codetabs`), mendemosikan otomatis gateway yang menolak segmen biner (`segmentBlockedGateways`), memvalidasi isi manifest (`#EXTM3U` / `<MPD`), mengikat `globalThis.fetch.bind(globalThis)` agar bebas `Illegal invocation`, serta memangkas timeout per kandidat (`4.2s` direct / `6.5s` relay).
3. **Pelestarian Referensi `loader.stats` & Perbaikan Retry Manifest `hls.js` (`src/lib/https-relay.js`, `src/lib/playback-engine.js`)**:
   - *Akar masalah*: `FragmentLoader` pada `hls.js@1.7` menyalin `frag.stats = loader.stats` sebelum `loader.load()` dipanggil; penggantian objek `this.stats = freshLoadStats()` membuat metrik fragmen tetap nol. Selain itu, saat manifest gagal dimuat sebelum `MANIFEST_PARSED`, pemanggilan `hls.startLoad(-1)` bersifat *no-op* di `hls.js`.
   - *Perbaikan*: Memutasi `this.stats` secara *in-place* (`resetLoadStats`) dan memanggil `hls.loadSource(streamUrl)` saat retry terjadi sebelum manifest ter-parse.
4. **Perlindungan Hotlink `referrerPolicy="no-referrer"` & Sumber Alternatif Otomatis (`src/components/Player.jsx`, `lib/upstream.mjs`, `server.js`)**:
   - Menambahkan `referrerPolicy="no-referrer"` pada elemen `<video>` dan `fetch`, memperbarui User-Agent standar browser + fallback otomatis `VLC/3.0.20` saat upstream mengembalikan `403`, serta menyediakan tombol cepat **Sumber cadangan / alternatif** bila terdapat varian channel sejenis di koleksi playlist.
5. **Validasi Ketat Lencana `Online` / `Offline` Beserta Child Variant (`src/lib/https-relay.js`, `server.js`, `src/lib/channel-health.js`)**:
   - *Akar masalah*: Respons teks error (`Rate limit exceeded` / JSON) atau master `.m3u8` yang child `chunklist.m3u8`-nya mati (`404`, misalnya saat `[Not 24/7]` sedang off-air) sebelumnya ikut terbaca `Online`, dan 48 probe serentak menguras kuota proxy publik.
   - *Perbaikan*: Memverifikasi `#EXTINF` hingga ke varian pertama `#EXT-X-STREAM-INF`, menolak `text/plain` & `application/json` pada stream biner, serta membatasi konkurensi probe statis (`2` worker) agar kuota relay selalu utuh untuk pemutaran video.
6. **Perbaikan Tampilan Lencana `Online` Melebar di Sidebar Pemutar (`src/styles.css`)**:
   - Memperbaiki selektor `.player-channel-item > span:not(.equalizer):not(.channel-health-badge)` agar lencana `Online` / `Offline` di daftar *Channel lainnya* tampil rapi dan proporsional di sisi kanan.

---

## 6. Audit Mendalam Fase 5: Akurasi Pemetaan Stasiun TV Nasional (Indosiar vs Moji vs BTV vs RTV) & Mesin ClearKey Android Chrome

Berdasarkan audit silang seluruh 11 katalog (`public/katalog/*.m3u`) terhadap siaran langsung aktual pada Android Chrome (`free-tv-seven.vercel.app`) serta referensi multi-repositori (`Bone TV`, `iptv-org`, `heriyadi07/iptv`, `Playlist-Campuran`, `Trrertv`), ditemukan dan diperbaiki temuan berikut:

1. **Koreksi Total Pemetaan ID Saluran DensTV & Prioritas Multi-Server Bone TV (`public/katalog/*.m3u`, `lib/playlist.mjs`)**:
   - *Akar masalah*: Path `op-flashcon-digdayahd-1.dens.tv/h/h207/{01,02,index}.m3u8` adalah siaran **Moji TV** (bukan Indosiar), `h/h210/{01,index}.m3u8` adalah **BTV** (bukan Moji), dan `h/h10/01.m3u8` pada `Garuda TV (Flashcon)` adalah **RTV** (bukan Garuda TV). Selain itu `bonetv.m3u` sempat melabeli `h/h202` (`Crema TV`) sebagai `Cinema World` dan `Animalplanethd2` sebagai `Zee Chinema`.
   - *Perbaikan*:
     - **Indosiar**: Menempatkan server utama **Bone TV / FirstMediaX ClearKey HD** (`atemecdnbalancer-voe.sysln.id/live/eds/IndosiarHD/mediampd/IndosiarHD.mpd`, `atemeshield1-voe.sysln.id`, `atemeshield2-voe.sysln.id`) sebagai Server 1–3, diikuti **DensTV `h/h235/02.m3u8` & `h/h235/index.m3u8`** (ID asli Indosiar), **Maxstream DASH**, dan **Indi DASH**.
     - **SCTV**: Menambahkan **Bone TV / FMX SCTV HD ClearKey** (`atemecdnbalancer-voe.sysln.id/live/eds/SCTVHD/mpd/SCTVHD.mpd`) di samping **DensTV `h/h217/01.m3u8`**.
     - **Moji**: Mengembalikan `h/h207/{01,index}.m3u8` khusus untuk **Moji HD**, ditambah **Moji FMX ClearKey HD** (`MOJIOChannel.mpd`) dan CloudFront HLS.
     - **BTV, RTV & Garuda TV**: Memetakan `h/h210` khusus ke **BTV**, `h/h10` khusus ke **RTV**, dan **Garuda TV** ke stream resminya (`hgmtv.com` 1080p/720p).
     - **Pelindung Identitas Parser (`DENSTV_HD_STATION_BY_PATH`)**: Bahkan bila pengguna mengimpor playlist pihak ketiga eksternal yang salah memberi nama `h207` sebagai Indosiar atau `h210` sebagai Moji, `parseM3U()` otomatis mengoreksi identitas stasiunnya, menormalisasi `&amp;` pada query URL, serta menjaga kunci `CNN Indonesia` vs `CNN` dan kanal aksara CJK (`三立新聞iNEWS`) tetap terpisah.
2. **Prioritas EME `org.w3.clearkey` & Serialisasi Teardown Shaka di Android Chrome (`src/lib/playback-engine.js`)**:
   - *Akar masalah*: Perangkat Android Chrome memiliki modul hardware `com.widevine.alpha` bawaan; pada manifest `.mpd` multi-DRM yang mencantumkan UUID Widevine sekaligus ClearKey tanpa server lisensi Widevine, ketiadaan `preferredKeySystems: ['org.w3.clearkey']` dapat memicu pemilihan key system yang salah. Selain itu `activeDash.detach()` bersifat asinkron sehingga perpindahan cepat antar-server DASH dapat menghapus `MediaKeys`/`src` milik server berikutnya, dan notifikasi pemulihan sementara (`"Mengalihkan ke pemutar HLS langsung perangkat…"`) tidak dibersihkan setelah event `playing`.
   - *Perbaikan*: Mengatur `drm.preferredKeySystems = ['org.w3.clearkey']` untuk semua kanal ClearKey, menyerialisasi `this.dashTeardown` sebelum memasang pipeline baru ke `<video>`, menjaga listener error Shaka agar tidak memutus pipeline sebelum `manifestParsed` selesai melakukan fallback, memangkas retry timeout manifest/DRM ke `7.5s` agar failover Multi-Server responsif, membersihkan otomatis *notice* pemulihan saat status `playing` tercapai, serta menaikkan cache `tivora.preset-pack.v13` agar perangkat klien langsung menyegarkan katalog terbaru.

---

## 7. Panduan Menjalankan di Server Produksi

### Menggunakan Node.js Langsung / PM2 / Systemd
```bash
npm ci
npm run build

# Opsional: atur variabel lingkungan produksi
export NODE_ENV=production
export PORT=3000
export TRUST_PROXY=true
export STREAM_SIGNING_KEY="$(openssl rand -hex 32)"

npm run start:prod
```

### Menggunakan Docker
```bash
docker build -t tivora-tv .
docker run -d --name tivora -p 3000:3000 \
  -e TRUST_PROXY=true \
  -e STREAM_SIGNING_KEY="$(openssl rand -hex 32)" \
  --restart unless-stopped \
  tivora-tv
```
