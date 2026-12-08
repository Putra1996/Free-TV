# Audit menyeluruh kanal — Desember 2026

Status: perbaikan aplikasi + data katalog diterapkan; seluruh 5.227 kanal dipindai, tidak ada lagi kanal yang *pasti* gagal karena bentuk datanya.
Tanggal uji: 2026-12-08 (UTC), lewat build produksi `free-tv-seven.vercel.app` dan Worker `lively-meadow-c248.puraputra04.workers.dev` (jalur yang sama dengan pemutar).

## 1. Ringkasan

- **5.227 kanal** di 11 playlist bundel dipindai satu per satu — bukan sampel. Bentuk data: 4.566 aliran HLS (`.m3u8`), 613 DASH (`.mpd`), 48 sisanya tautan tanpa ekstensi/perantara.
- **Dua bug aplikasi ditemukan dan diperbaiki** (bagian 3): parser memotong tanda kurung penutup milik URL, dan satu kanal dipasang di alamat `http://` sehingga diblokir browser sebagai *mixed content*.
- **Enam entri dibuang** karena terbukti tidak mungkin diputar (alamat direktori, tautan berbagi, sisa baris playlist, `http://`) dan **empat URL diperbaiki** (GSTV dan New K-Movies di dua playlist).
- Setelah perbaikan: **5.187 kanal bersih**, **39 kanal bertipe tidak dikenal** (perantara/radio, bukan bug), **1 kanal terenkripsi tanpa kunci**. Temuan yang memblokir pemutaran: **0**.
- **3.656 kanal (69,9%) tidak punya server cadangan.** Itu sebab struktural keluhan "kanal tidak bisa diputar": ketika satu host mati, tidak ada tombol *Server cadangan* yang bisa menolong. Failover otomatis hanya berjalan untuk 1.571 kanal sisanya.
- `npm test` kini **294/294 lulus** (sebelumnya 2 gagal karena kanal `http://` di `utama`), `npm run audit:dom` tetap 542 elemen.

## 2. Metode

Dua lapis, karena 5.227 URL tidak boleh dipanggil dari CI:

1. **Statis (`npm run audit:playability`)** — memeriksa setiap kanal di `public/katalog/*.json`: skema URL, kurung/siku tidak berpasangan, spasi mentah, sisa `#EXTINF` di dalam URL, kredensial tertanam, host privat, tautan berbagi berkas, alamat direktori, dan aliran terenkripsi tanpa kunci. Hasilnya dipakai sebagai penjaga regresi (`tests/unit/catalog-playability.test.mjs`).
2. **Dinamis (relay produksi `?rewrite=1`)** — untuk membuktikan hidup/mati per host, karena CDN sering menolak permintaan tanpa `Origin`/`Referer` (403/hotlink) sehingga uji langsung dari luar browser menyesatkan. Parameter `probe=1` di relay produksi masih tidak andal (Worker terpasang belum menerapkannya).

Keterbatasan yang jujur: kanal yang lolos uji statis **belum tentu hidup**. Status hidup/mati per kanal tetap milik penyedia dan berubah tiap hari; aplikasi hanya bisa (a) tidak memperparah dengan data rusak, (b) gagal cepat, dan (c) menawarkan server cadangan bila ada.

## 3. Akar masalah di aplikasi

### 3.1 Parser memotong `)` yang sah — kanal MediaKind/m3u8-cmaf mati

`lib/playlist.mjs` membuang **semua** tanda kurung penutup di ujung setiap baris URL:

```js
const rawUrl = (…).trim().replace(/\)+$/, '');
```

Aturan itu dimaksudkan membersihkan artefak playlist (`…/live.m3u8)`), tetapi ikut memotong URL yang memang berakhir dengan `)`, misalnya `…/manifest(format=m3u8-cmaf)` — format HLS yang dipakai MediaKind/AWS. Akibatnya kanal seperti **GSTV (720p)** selalu gagal walau sumbernya sehat (`#EXTM3U`, varian 720p).

Perbaikan: hanya `)` yang **tidak berpasangan** yang dibuang (`stripUnbalancedTrailingParens`), plus koma/titik koma pemisah di ujung baris. Fungsi yang sama dipakai `lib/catalog-curation.mjs` (`mirrorLineUrl`) agar sinkronisasi playlist tidak lagi menolak mirror yang sehat. Diuji di `tests/unit/playlist.test.mjs`.

### 3.2 Satu kanal `http://` — diblokir sebagai mixed content

`utama.m3u` memuat **ANTV HD (DhanyTV)** di `http://103.165.207.108:8000/…`. Halaman aplikasi selalu `https`, jadi permintaan itu diblokir browser sebelum relay sempat dipakai; relay produksi juga tidak menerima respons dari IP tersebut. Entri dibuang (lihat 6.1) dan kelas `insecure-http` sekarang dihitung sebagai temuan yang memblokir.

### 3.3 Diagnosis di layar error

Panel "Channel belum dapat diputar" kini menampilkan **host sumber** (`Sumber: cdn1-reg2.mm.oxygen.id`). Sebelumnya pengguna hanya melihat pesan dan tidak tahu apakah masalahnya di satu CDN atau di perangkatnya — informasi ini juga yang dibutuhkan saat melaporkan kanal mati.

## 4. Temuan statis seluruh katalog

| Kelas | Jumlah | Arti |
|---|---:|---|
| `ok` | 5.187 | Bentuk data sah; hidup/mati tergantung penyedia |
| `unknown-kind` | 39 | Tidak ada penanda format di URL — diperiksa di 4.1 |
| `drm-encrypted` | 1 | `&FLIX SD` (`yuppcdn.net/drm/…`) tanpa kunci: butuh lisensi |
| `malformed-url` / `non-media-link` / `directory-url` / `insecure-http` / `private-host` | **0** | Semua sudah dibersihkan ronde ini |

### 4.1 Rincian 39 kanal tanpa penanda format

| Kelompok | Jumlah | Status |
|---|---:|---|
| Perantara YouTube `kister.net/mpl/yt2m3u8` | 22 | **Mati** — relay produksi gagal (proxy pihak ketiga) |
| Radio Icecast/Shoutcast (`siar.us`, `zeno.fm`, `radioca.st`, …) | 10 | Audio saja; klasifikasi HLS membuat pemutar video gagal |
| Perantara `.php` (`cdn.qd.je`, `filegear-sg.me`) | 2 | Bergantung token per sesi |
| `stream.urfan.id/moji`, `/btv` | 2 | **Hidup** (HLS valid) — hanya klasifikasi yang kosong |
| Amazon `live.livx` (ONESPORT) | 1 | **Mati** — diprobes ulang ronde ini |
| Lain-lain | 2 | Belum pasti |

Dua kanal `stream.urfan.id` membuktikan `streamKind` kosong hanyalah keterbatasan klasifikasi, bukan kerusakan data.

### 4.2 Beban lain yang sengaja dipertahankan

| Temuan | Jumlah | Alasan dipertahankan |
|---|---:|---|
| Template nonce `[NONCE]` (Xumo/LG/Amagi) | 34 | Struktur URL benar, tetapi nonce hanya dibuat aplikasi resmi; kandidat dibuang bila ada pengganti |
| DRM ClearKey membawa kunci | 509 | Bisa diputar lewat Shaka (`data.drm.clearKeys`); 0 Widevine |
| Port non-443 | 115 | `:1937` 35, `:8443` 34, `:4555` 9, `:8089` 7, `:3870` 6 — banyak yang sehat, hanya perlu relay |
| Aliran DASH `.mpd` | 613 | Shaka; sebagian butuh `encoding`/manifest-nya sendiri |

## 5. Konsentrasi host dan celah failover

Failover otomatis di `Player.jsx` hanya berjalan bila kanal punya saudara dengan identitas sama di playlist yang sama (`canFailoverBetweenChannels`). Diukur dengan aturan itu:

**3.656 dari 5.227 kanal (69,9%) tidak punya cadangan.** Sepuluh host penyumbang terbesar:

| Host | Kanal tanpa cadangan | Catatan |
|---|---:|---|
| `ott-balancer.tvri.go.id` | 267 | Host sehat (5 varian terverifikasi); sisanya memang satu-satunya sumber |
| `live.fptplay53.net` | 128 | Semua kanal Vietnam di host ini tunggal |
| `otte.live.fly.ww.aiv-cdn.net` | 90 | Umumnya butuh ClearKey |
| `astatv.karaa.web.id` | 79 | Token per segmen; 20 nama tanpa sumber lain |
| `5bf7b725107e5.streamlock.net` | 71 | Wowza TV lokal |
| `op-flashcon-digdayahd-1.dens.tv` | 55 | DensTV kanal eksklusif |
| `fennecfiber.s3.eu-north-1.amazonaws.com` | 39 | Rekaman event (S3) |
| `flv.intechmedia.net` | 39 | TV komunitas |
| `livefta.malimarcdn.com` | 38 | TV Asia Tenggara |
| `cdn-live.dltv.ac.th` | 30 | DLTV Thailand |

Kanal AstaTV yang **tidak punya cadangan sama sekali** — 79 entri, 20 nama: Al Jazeera English HD, France 24 English HD, CGTN HD, NHK World Premium HD, beIN Sports XTRA HD, beIN Sports XTRA 2 HD, Bandung TV, TV9 Nusantara, Surau TV, Animal Planet HD, Discovery Channel HD, Love Nature 4K, CGTN Documentary HD, Knowledge+ HD, HBO HD, AXN HD, MNC Entertainment HD, TV5 Monde HD, Magna Channel HD, Indonesiana TV. Untuk nama-nama ini tidak ada satu pun sumber lain di katalog; perbaikan hanya bisa dari penyedia atau penambahan sumber baru yang terverifikasi.

## 6. Perubahan data katalog

### 6.1 Entri dibuang (tidak mungkin diputar)

| Kanal | Playlist | Bukti |
|---|---|---|
| beIN Sports 1 HD | bonetv | URL berupa direktori `012v4.goiptv.us.ci/stream/starhub/beinsportshd/` (bukan manifest) |
| Awaaz India TV (720p) [Not 24/7] | bonetv | Baris URL bercampur `#EXTINF` kanal berikutnya |
| Awaaz India TV | geulistv | Idem |
| `! 01 TV GEULIS PISAN` | geulistv | `bit.ly/42Mt7Os` — tautan pendek, bukan media |
| (nama kanal adalah URL) | geulistv | `https://sfile.co/sff7K5jJAwA` — halaman berbagi berkas |
| ANTV HD (DhanyTV) | utama | `http://103.165.207.108:8000/…` mixed content; relay produksi gagal |

### 6.2 URL diperbaiki

| Kanal | Playlist | Perbaikan |
|---|---|---|
| GSTV (720p) | bonetv, geulistv | `…manifest(format=m3u8-cmaf)` — `)` hilang dikembalikan; diverifikasi `#EXTM3U` + varian 720p |
| New K-Movies | bonetv, geulistv | `…ads.givn=[NONCE]` — `]` hilang dikembalikan (masih bergantung nonce penyedia) |

### 6.3 Metadata

`public/katalog/manifest.json` diselaraskan: `utama` 456 → 455 kanal. Audit konflik identitas dijalankan ulang: **2.773 URL unik, 0 konflik**, 92 fingerprint karantina tidak berubah.

## 7. Bukti uji dinamis (relay produksi, 2026-12-08)

| Kanal / host | Uji | Hasil | Klasifikasi |
|---|---|---|---|
| TVRI Nasional (`ott-balancer`) | master langsung | `#EXTM3U`, 5 varian 240p–1080p | Online |
| RCTI HD (R+) | relay `?rewrite=1` | master + 3 varian (360p/480p/720p), anak playlist dibungkus Worker | Online |
| SCTV HD (Oxygen Reg2) | relay | `#EXTM3U`, `MEDIA-SEQUENCE` bergerak | Online |
| TVRI via DensTV (`h/h17/01.m3u8`) | relay | `#EXTM3U`, 10 segmen `.ts` valid | Online |
| MOJI / BTV (`stream.urfan.id`) | langsung | HLS valid | Online |
| GSTV setelah perbaikan | langsung | `#EXTM3U` 720p | Online |
| AstaTV (`/api/s/<id>.m3u8`) | langsung + relay | gagal (token per segmen) | Dibatasi penyedia |
| Perantara YouTube (`kister.net`) | relay | gagal | Server mati |
| Amazon `.livx` (`d1zqtf09wb8nt5.cloudfront.net`) | langsung | gagal | Server mati |
| `&FLIX SD` (`yuppcdn.net/drm/…`) | — | butuh lisensi | Dibatasi penyedia (DRM) |
| ANTV (`103.165.207.108:8000`) | relay | gagal + `http://` | Dibuang |

## 8. Rekomendasi berikutnya

1. **Radio (10 kanal)** — klasifikasikan sebagai audio agar tidak masuk jalur HLS; pemutar `<audio>` bisa langsung memainkan Icecast. Perubahan ini menyentuh mesin pemutaran, jadi perlu uji perangkat.
2. **Perantara YouTube (22 kanal)** — `kister.net` tidak stabil; opsi yang lebih tahan lama adalah memutar sumber YouTube langsung di iframe/`video` resmi, atau membuang kanal ini dari katalog.
3. **Template nonce (34 kanal)** — buang bila ada sumber pengganti; sampai saat itu biarkan sistem kesehatan kanal menandainya Offline.
4. **ANTV** — belum ada sumber HTTPS terverifikasi; tambahkan kembali hanya setelah diuji lewat relay.
5. **Host tanpa cadangan** — `live.fptplay53.net` (128) dan `dce-fs-live-dazn-cdn.dazn.com` (45) paling terasa: satu host mati, ratusan kartu mati tanpa alternatif.

## 9. Verifikasi

```bash
npm run audit:playability   # 5.227 kanal: 0 temuan pemblokir, 39 tanpa penanda, 1 DRM tanpa kunci
node scripts/audit-catalog.mjs   # 2.773 URL unik, 0 konflik identitas
npm run audit:dom           # shell 542 elemen (≤560), kartu 14/13/21/22 (≤15/≤23)
npm run build && npm test   # 294 tes lulus
```

Regresi dijaga oleh:
- `tests/unit/catalog-playability.test.mjs` — tidak ada kanal dengan URL yang pasti gagal, `)` milik GSTV utuh, tidak ada tautan berbagi/direktori.
- `tests/unit/playlist.test.mjs` — `stripUnbalancedTrailingParens` menjaga kurung berpasangan dan tetap membuang artefak.
- `tests/unit/catalog-regressions.test.mjs` — jumlah kanal di `manifest.json` harus sama dengan isi `.m3u`.
