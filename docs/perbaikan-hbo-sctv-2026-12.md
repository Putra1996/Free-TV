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
- `HBO 1/2/Boxing/Comedy/Latino/Zone` ternyata **tidak** bisa diputar (lihat
  bagian 6). Semuanya sudah dibuang dari katalog pada ronde lanjutan, bukan
  dibiarkan sebagai kartu "Online" yang menipu.

## 6. Ronde lanjutan (2026-12-11): kartu "Online" tetapi tidak bisa dibuka

Laporan pengguna: dari seluruh daftar HBO hanya **HBO HD** dan **HBO Vietnam**
yang benar-benar menampilkan gambar; HBO 1, HBO 2, HBO Latino, HBO Zone (juga
Boxing dan Comedy) berlabel hijau "Online" tetapi tidak pernah terbuka.

### 6.1 Kenapa label "Online" menipu

Status sehat kanal hanya memeriksa **manifest**. Keenam entri DASH di atas
menjawab HTTP 200 pada `cenc.mpd`, jadi badge menyala — padahal video tetap tidak
akan pernah muncul.

### 6.2 Bukti: isi MPD tidak sama dengan klaim playlist

| Entri katalog | Endpoint | Isi MPD (dibaca lewat relay) | keyId di playlist | Hasil |
|---|---|---|---|---|
| HBO 1 | `otte…aiv-cdn.net/iad-nitro/…/xrs2ntety1/…/cenc.mpd` | PSSH Widevine (`edef8ba9…`) + PlayReady, `LA_URL` `prls.atv-ps.amazon.com/cdp` | `3fafc244…` | tidak terbuka |
| HBO 2 | `…/zilmviiwo5/…/cenc.mpd` | idem | `e8c6a262…` (= KID di PSSH) | tidak terbuka |
| HBO Boxing | `…/dub-nitro/…/cmtyd9kpfe/…/cenc.mpd` | idem | `a4b2fe10…` (= KID di PSSH) | tidak terbuka |
| HBO Comedy | `…/iad-nitro/clients/dash/enc/f6ns8qsqde/…/cenc.mpd` | idem | `217624a3…` | tidak terbuka |
| HBO Latino | `a201aivottlinear-a.akamaihd.net/OTTB/…/pybcooahnm/…/cenc.mpd` | idem | `440df5a5…` | tidak terbuka |
| HBO Zone | `…/u7xfabrc5b/…/cenc.mpd` | idem | `0b380bec…` (= KID di PSSH) | tidak terbuka |
| HBO Vietnam | `s2129134.cdn.mytvnet.vn/pkg20/live_dzones/hbo.smil/manifest.mpd` | PSSH PlayReady/Widevine, `AESCTR` | `09ddfe3d…` | **terbuka** (dikonfirmasi pengguna) |
| HBO HD | `astatv.karaa.web.id/api/s/956.m3u8` | HLS bersih, tanpa `EXT-X-KEY` | – | **terbuka** |

Kesimpulan: jalur ClearKey di pemutar **tidak** rusak (HBO Vietnam memakai jalur
yang sama dan tampil). Kerusakannya ada di keenam endpoint Amazon AIV/akamaihd:
MPD hanya menyediakan lisensi Widevine + PlayReady milik Amazon, sedangkan
`license_type=org.w3.clearkey` di playlist hanyalah tempelan — pasangan kuncinya
tidak membuka stream. Tidak ada cara legal maupun teknis membuat browser
mendekripsi feed berlisensi itu, jadi entri tersebut dibuang, bukan "diperbaiki"
dengan kunci karangan.

### 6.3 Yang dikerjakan

1. `lib/known-misleading-streams.mjs` — enam stream id AIV/akamaihd keluarga HBO
   masuk karantina (`HBO_DRM_ONLY_DASH_ID_RE`), sehingga sync katalog berikutnya
   tidak memunculkannya lagi.
2. `node scripts/prune-catalog.mjs` → **7 entri** hilang (6 di `geulistv`,
   1 di `bonetv`); `public/katalog/*.json` dibangun ulang (katalog 5.214 kanal).
3. Sisa entri HBO di seluruh katalog: **HBO HD** (AstaTV 956, semua playlist) dan
   **HBO Vietnam** (`bonetv`) — keduanya yang memang bisa dibuka pengguna.
4. `vercel.json` — cache `/katalog/*` diturunkan dari 1 jam ke 5 menit
   (`stale-while-revalidate=3600`), supaya perbaikan katalog sampai ke perangkat
   tanpa menunggu cache lama berjam-jam.
5. `src/lib/library.js` — paket preset naik `v20` → `v21`. Tanpa ini ponsel yang
   sudah pernah membuka aplikasi akan terus memakai daftar kanal lama dari
   `localStorage` (HBO 1/2/Latino/Zone tetap muncul); dengan versi baru, preset
   disinkronkan ulang sekali dan entri yang sudah dibuang hilang sendiri.
6. Penjaga regresi:
   - `catalog-regressions.test.mjs` — kanal bernama HBO tidak boleh memakai
     `aiv-cdn.net/…/clients/dash/enc/` atau `a201aivottlinear-a.akamaihd.net`,
     dan feed HBO Vietnam harus tetap ada;
   - `catalog-identity-audit.test.mjs` — enam URL itu wajib terkarantina,
     sedangkan entri AIV lain (beIN, FOX Sports, TNT) **tidak** ikut dikarantina
     karena belum diuji satu per satu.

Hasil: `npm test` **310/310**, `npm run audit:dom` shell 465 (≤ 560),
`npm run audit:playability` 0 temuan pemblokir, `npm run audit:catalog`
0 konflik.

### 6.4 Catatan jujur

- Pemutaran di browser tetap tidak bisa diuji di sandbox (Chromium gagal
  diunduh); bukti di sini adalah isi MPD/PSSH lewat relay yang sama dengan
  pemutar plus konfirmasi pengguna bahwa HBO HD & HBO Vietnam tampil.
- `otte.live.fly.ww.aiv-cdn.net` masih dipakai 95 kanal lain (beIN, FOX Sports,
  TNT, NBA TV, dst.) dengan pola ClearKey serupa. Belum dikarantina massal:
  butuh uji per kanal. Kalau ada yang juga "Online tapi tidak terbuka", laporkan
  nama kanalnya dan pola yang sama akan diterapkan.
- Feed HBO gratis alternatif sudah dicari dan habis: `useetv` (401), `tvprem`
  (rekaman 2024), `bantel` (403), `onnethn` (encoder berhenti 15:42 UTC),
  `livedoomovies`/`zaltvplayer` (404), `mytvnet` hanya zona `hbo`.

## 7. Menambah kanal HBO yang benar-benar bisa diputar (ClearKey 3BB)

Setelah pembersihan bagian 6, grup HBO tinggal 2 kanal (HBO HD AstaTV dan HBO
Vietnam). Permintaan berikutnya: HBO kurang, tambah lagi.

Kandidat dicari di sumber yang **sama jenisnya** dengan HBO Vietnam, yaitu MPEG-DASH
`cenc` dengan kunci ClearKey statis (jalur yang sudah terbukti tampil di aplikasi
ini), bukan feed berlisensi Widevine/PlayReady seperti Amazon AIV.

Hasilnya, 5 kanal dari **3BB GigaTV (Thailand)**:

| Kanal | Endpoint | KID (di playlist) | Bukti |
|---|---|---|---|
| HBO Asia HD | `cnt1-streamer9.cdn.3bbtv.com:8443/3bb/live/103/103.mpd` | `9c5735afb4fd402580360aed8364469c` | probe relay 200; **PSSH MPD memuat KID ini** (cocok) |
| HBO Signature | `cco-streamer1.cdn.3bbtv.com:8443/3bb/live/104/104.mpd` | `0db89bae851440a5994f5893ad480494` | probe relay 200 |
| HBO Hits | `cco-streamer1.cdn.3bbtv.com:8443/3bb/live/105/105.mpd` | `7c04b8e7aa524afea879b2ed1aef8242` | probe relay 200 |
| HBO Family | `cco-streamer1.cdn.3bbtv.com:8443/3bb/live/106/106.mpd` | `07b138f30ad3441ca5a2f476e550af25` | probe relay 200; kunci ini juga muncul identik di dua playlist publik berbeda |
| Cinemax | `cco-streamer1.cdn.3bbtv.com:8443/3bb/live/107/107.mpd` | `f48caba466394e93b50780f21798787a` | probe relay 200 |

Hasil di katalog: grup HBO kini **HBO HD, HBO Asia HD, HBO Signature, HBO Hits,
HBO Family, HBO Vietnam** (+ Cinemax sebagai saudara premiumnya) — 5 di antaranya
berlabel HBO, bukan lagi 2.

Catatan teknis:

- Kelima entri ditulis dengan `#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey`
  + `license_key=KID:KEY`, format yang sama dengan HBO Vietnam.
- Ditempatkan di `geulistv` dan `bonetv` (sumber yang tampak di daftar pengguna);
  URL sama persis sehingga aplikasi menggabungkannya menjadi satu kartu.
- Paket preset dinaikkan `v21` → `v22` supaya perangkat lama ikut menyinkronkan
  ulang dan melihat kanal baru.
- Penjaga regresi baru di `catalog-regressions.test.mjs`: nama, URL, `streamKind`
  DASH, tipe ClearKey, dan KID wajib persis sama; kunci wajib 32 digit hex.

Batasan jujur: kunci ClearKey 3BB bisa berputar kapan saja. Kalau salah satu kanal
berhenti, yang perlu diperbarui hanya pasangan KID:KEY pada empat baris KODIPROP —
bukan URL-nya. Pemutaran nyata tetap tidak bisa diuji di sandbox ini (Chromium
gagal diunduh), jadi verifikasi di sini adalah probe manifest lewat relay + PSSH
MPD, ditambah fakta bahwa jalur ClearKey yang sama sudah terbukti memutar HBO
Vietnam di perangkat Anda.

## 8. SCTV "kambuh": segmen bergulir disegarkan, bukan dimatikan

Laporan: SCTV sempat jalan, lalu beberapa saat kemudian error dan tidak bisa
diputar sama sekali.

### 8.1 Temuan (relay produksi, 2026-12-11)

| Uji | Hasil |
|---|---|
| `cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8` | 200, `MEDIA-SEQUENCE 29948` |
| `cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8` (±1 menit kemudian) | 200, `MEDIA-SEQUENCE 29955` |
| Panjang segmen | 3 detik; jendela playlist hanya ±20 segmen (±60 detik) |
| Segmen yang sudah lewat jendela (dari playlist sebelumnya) | 404/500 lewat relay |

Artinya endpoint **tidak mati**: playlist terus maju dan nama segmen memakai prefix
sesi (`jy776qk2bu.ts`, `jy776qk3y9.ts`, …) yang berganti. Penyebab "kambuh":
kegagalan **segmen** (404 karena sudah lewat jendela, atau 403/429 saat penyedia
membatasi) diperlakukan sebagai kegagalan permanen — `networkFailure` langsung
memanggil `fail()` untuk status 401/403/404/410, kanal ditandai Offline, lalu
pemutar berpindah server. Karena keempat region Oxygen berbagi sesi yang sama,
server cadangan pun kena hal yang sama → "tidak bisa diplay".

### 8.2 Perbaikan

`src/lib/playback-engine.js` — metode baru `refreshLivePlaylist()` dipanggil dari
`networkFailure()` **sebelum** keputusan gagal:

- hanya untuk HLS yang sudah pernah membaca manifest/berputar dan gagal di
  **segmen** (`fragLoadError`), bukan playlist/manifest — playlist yang menolak
  tetap failover server seperti sebelumnya;
- status 404 (segmen basi) dan 403/429 (penyedia membatasi) memicu penyegaran:
  percobaan pertama `hls.startLoad(-1)` (lompat ke ujung siaran, playlist baru),
  percobaan kedua membangun ulang instance hls.js dengan sesi/prefix baru;
- anggaran **3 penyegaran per 60 detik**; setelah habis siaran dinyatakan gagal
  supaya failover server tetap terjadi (tidak ada loop tanpa akhir);
- pesan dibuat jujur: "Segmen basi — muat ulang playlist…", "Penyedia membatasi
  (403) — muat ulang playlist…", dan bila benar-benar habis: "Penyedia menolak
  sementara (403). Tunggu atau pilih server lain."
- selama pemulihan status tetap `recovering`, jadi kanal **tidak** ditandai
  Offline dan pemutaran tidak berpindah server tanpa perlu.

### 8.3 Penjaga regresi

`tests/unit/playback-engine.test.mjs`:

- segmen 404 → status `recovering`, `startLoad` dipanggil, instance hls tidak
  dibangun ulang pada percobaan pertama;
- 403 → tetap `recovering` dengan pesan pembatasan;
- anggaran habis setelah 3 percobaan → barulah `error`;
- kegagalan playlist/manifest, DASH, dan kanal yang belum pernah membaca manifest
  **tidak** memakai jalur ini.

Anggaran ukuran tetap dijaga: chunk `Player-*.js` 81.9 KB (< 80 KB… diukur ulang
oleh `ui-overhaul-audit`), `npm test` **315/315**, `audit:dom` shell 465,
`audit:playability` 0 pemblokir.

### 8.4 Batasan jujur

Pemutaran nyata tetap tidak bisa diuji di sandbox (Chromium gagal diunduh);
bukti di sini adalah struktur playlist Oxygen lewat relay, perilaku kode pada
simulasi hls.js, dan laporan pengguna. Kalau setelah ini masih "kambuh", kemungkinan
berikutnya adalah pembatasan IP oleh Oxygen (`lancartech-status/banned`) yang
butuh penanganan terpisah.

## 9. Tindak lanjut: berhenti di "Menyambungkan kembali · upaya 3/3"

Bukti pengguna setelah rilis 8: SCTV HD Oxygen Reg2 berhenti dengan video beku dan
overlay "Menyambungkan kembali… upaya 3/3". Artinya siaran **tidak** dimatikan
(perbaikan 8 bekerja), tetapi pemulihan berhenti di hitungan ketiga dan tidak pernah
berubah lagi.

### 9.1 Sebab

1. `recoveryAllowed()` memakai anggaran 3 upaya / 60 detik. Setelah anggaran habis,
   `networkFailure()` langsung `fail()`. Masalahnya: kalau `hls.js` tidak lagi
   memancarkan event error (umum setelah `startLoad(-1)` tidak menemukan live edge),
   tidak ada kode yang memanggil `fail()` — status tertahan di `recovering` dengan
   hitungan 3/3 selamanya. Inilah yang terlihat sebagai video beku.
2. Jalur `refreshLivePlaylist` hanya menangani status 404 dan 403/429 pada
   `fragLoadError`. Kegagalan jaringan berstatus `0` (`fragLoadError` tanpa kode
   HTTP, timeout segmen) jatuh ke jalur pemulihan umum dan menghabiskan anggaran
   lebih cepat tanpa menyegarkan playlist.
3. `orderedGateways()` tidak mengingat bahwa sebuah relay baru saja **ditolak
   penyedia untuk host tertentu**. Worker Cloudflare dan fungsi Vercel memakai
   rentang IP berbeda; Oxygen memblokir salah satunya secara bergiliran, sehingga
   permintaan berikutnya mengulang jalur yang sama dan gagal dengan pola yang sama.

### 9.2 Perbaikan

- `src/lib/recovery-restart.js` (modul malas, di luar chunk `Player`):
  saat anggaran habis, satu **pembangunan ulang penuh** dilakukan — instance
  hls.js dibuang, sesi/playlist baru dibuat lewat `startHlsPipeline`. Pengawas
  waktu 12 detik memastikan bila siaran tetap tidak berjalan, status berubah
  menjadi `error` dengan pesan jujur, sehingga tombol **Coba lagi**,
  **Server cadangan**, dan **Channel lain** muncul. Tidak ada lagi diam di 3/3.
- Bendera `context.hardRebuild` direset begitu siaran benar-benar berjalan
  (`confirmPlaying`), jadi pemulihan berikutnya tetap mendapat satu kesempatan
  bangun ulang.
- `src/lib/https-relay.js`: cooldown **per pasangan relay + host** selama 3 menit
  saat relay menerima 401/402/403/429. `orderedGateways()` melewati pasangan itu
  untuk host tersebut saja, lalu kembali memakainya setelah cooldown habis atau
  halaman dimuat ulang. `resetRelayState()` ikut membersihkannya. Relay `custom`
  dan relay ekstra milik pengguna tidak disaring — konfigurasi eksplisit pengguna
  tidak boleh diam-diam dilewati.

### 9.3 Penjaga regresi

- `tests/unit/playback-engine.test.mjs`: anggaran habis → pipeline dibangun ulang
  sekali (instance hls kedua) dan tidak langsung `error`; kegagalan berikutnya
  berakhir `error` dengan pesan yang menawarkan Coba lagi/server lain.
- `tests/unit/pages-relay.test.mjs`: relay yang menerima 403 untuk host Oxygen
  tidak dicoba ulang untuk host itu, sementara host Oxygen lain tetap memakai relay
  yang sama (blokir bersifat per host, bukan mematikan relay global).

### 9.4 Verifikasi

- `npm test` **317/317** lulus.
- `npm run audit:dom` shell 465 elemen (kartu ≤15, varian ≤23) → OK.
- `npm run audit:playability` 0 pemblokir; `audit:catalog` 5226 entri, 0 konflik.
- `Player-*.js` 81.910 byte (< 80 KB), bundel eager 147.443 byte gzip
  (< 144 KB). **Sisa margin hanya belasan byte** — penambahan logika pemutar
  berikutnya wajib lewat modul malas seperti `recovery-restart.js`.

### 9.5 Batasan jujur

Pemutaran nyata tidak diuji di sandbox (unduhan Chromium gagal). Yang terbukti:
playlist Oxygen bergulir lewat Worker/Vercel (HTTP 200, `MEDIA-SEQUENCE` naik),
segmen di-rewrite ke Worker, dan perilaku pemulihan pada simulasi hls.js. Kalau
Oxygen memblokir **semua** relay sekaligus, hasilnya kini pesan jujur + tombol
pindah server, bukan pemulihan otomatis — itu batas penyedia, bukan bug pemutar.

## 10. Koreksi: cooldown relay per host dibatalkan

Rilis #79 menambahkan cooldown **per pasangan relay + host**: relay yang menjawab
401/402/403/429 untuk sebuah origin *dilewati* selama 3 menit. Laporan pengguna
setelah rilis itu: SCTV tampil **offline dan tidak bisa diputar**.

### 10.1 Sebab

pemeriksaan status channel (`probeStreamViaBridge`) memakai
`fetchResourceViaBridge` → `orderedGateways()`. Ketika satu relay (mis. Worker
Cloudflare) sekali saja menjawab 403 untuk host Oxygen, relay itu **dihapus** dari
daftar kandidat untuk host tersebut. Kalau jalur lain (langsung/CORS, gateway
publik) juga tidak tersedia, daftar kandidat menjadi kosong → pemeriksaan status
gagal → channel ditandai `offline`, dan percobaan putar berikutnya juga gagal
sebelum sempat menyentuh segmen.

Kesalahannya ada pada keputusan **membuang** jalur, bukan pada idenya
"jangan mengulang jalur yang baru ditolak".

### 10.2 Tindakan

- Seluruh perubahan cooldown di `src/lib/https-relay.js` **dikembalikan** ke
  perilaku sebelum #79 (perilaku yang sama dengan rilis #78). Tidak ada jalur yang
  dihapus dari daftar kandidat; `segmentBlockedGateways` yang lama tetap memakai
  penjaga `otherBinaryAvailable` sehingga jalur terakhir tidak pernah dibuang.
- Perbaikan pemulihan di sisi pemutar (bagian 9) **dipertahankan**: anggaran habis
  → satu pembangunan ulang → bila tetap gagal, pesan jujur + tombol Coba lagi /
  Server cadangan / Channel lain. Pengawas waktunya dilonggarkan dari 12 ke 18 detik.
- Bendera `hardRebuild` dipindah dari `context` ke objek `pipeline` supaya tidak
  bergantung pada `context` yang mungkin tidak ada pada jalur tertentu.

### 10.3 Pelajaran

Heuristik urutan relay hanya boleh **menurunkan prioritas**, tidak boleh
mengurangi daftar kandidat, dan tidak boleh memengaruhi probe status: probe yang
gagal berarti channel tampak "offline" padahal penyedianya hidup. Setiap
perubahan semacam ini harus diuji lewat `probeStreamViaBridge`, bukan hanya
`fetchResourceViaBridge`.

Anggaran ukuran setelah koreksi: `Player-*.js` 81.902 byte (< 80 KB), eager
147.370 byte gzip (< 144 KB), `npm test` **316/316**.

---

## 11. Audit liveness varian SCTV (11 Des 2026)

Semua varian SCTV di katalog adalah jalur yang sama di CDN Oxygen
(`/hls/sctv/index.m3u8`), diulang di 9 berkas mirror. Diperiksa satu per satu
lewat relay Worker (`?probe=1&url=<url>`) karena sandbox tidak punya akses
jaringan langsung:

| Varian | URL | Hasil |
| --- | --- | --- |
| SCTV HD (Oxygen Reg2) | `https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8` | **200**, jendela geser hidup (`#EXT-X-MEDIA-SEQUENCE` naik terus) |
| SCTV HD (Oxygen Reg3) | `https://cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8` | **200**, jendela geser hidup |
| SCTV HD (Oxygen Reg4) | `https://cdn1-reg4.mm.oxygen.id/hls/sctv/index.m3u8` | **200** (dua percobaan pertama gagal acak, percobaan ketiga berhasil) |
| SCTV HD (Oxygen Reg2-B) | `https://cdn3-reg2.mm.oxygen.id/hls/sctv/index.m3u8` | **200** (percobaan pertama gagal acak, kedua berhasil) |

Kesimpulan: **tidak ada varian yang mati**, jadi tidak ada yang dipangkas dari
katalog — pemangkasan berdasarkan probe tunggal akan salah, karena relay sesekali
gagal acak. Ini juga mengonfirmasi aturan dari bagian 10: probe yang gagal
sesaat bukan bukti kanal mati.

Catatan: entri berlabel "SCTV" lain di katalog (`SCTV3`…`SCTV22`, `SCTV Phim`)
adalah kanal Vietnam dari `vtvprime.vn`, **bukan** SCTV Indonesia.

Pencarian server SCTV Indonesia tambahan dari sumber publik: daftar
`iptv-org/iptv` (`streams/id.m3u`, 11 Des 2026) **tidak memuat entri SCTV**
sama sekali, jadi tidak ada server pembanding publik yang bisa ditambahkan.
SCTV dari portal `nonton.mcmc.my.id` (kanal 201, penyedia Vidio) berada di balik
login + proteksi DevTools, sehingga tidak dipakai.

---

## 12. SCTV "main sebentar lalu error" (11 Des 2026)

### Temuan
Diukur dari production memakai `GET /api/diag?url=…` (endpoint baru):

- `cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8` **dari Vercel** → `Network connection lost` (CDN menutup koneksi).
- URL yang sama **dari Cloudflare Worker** → **200**, manifest bergulir segar (`#EXT-X-MEDIA-SEQUENCE: 3939`).

Artinya CDN Oxygen kadang mereset koneksi ke salah satu jalur relay. Itu sendiri
tidak fatal — masalahnya ada di aturan blacklist: di
`fetchResourceViaBridge`, **satu** kegagalan jaringan pada `edge-relay`
langsung memanggil `markRelayDown()` = relay dimatikan **5 menit**. Setelah reset
pertama, semua segmen/manifest berikutnya jatuh ke gateway lemah → siaran yang
sudah jalan tiba-tiba mati ("sebentar lalu error").

### Perbaikan
- `markRelayDown()` (hard failure 429/5xx) tetap 5 menit.
- Kegagalan jaringan murni (`TypeError`/`AbortError`) kini memakai hitungan:
  **3 kali beruntun dalam 2 menit** baru memberi jeda **60 detik**, dan hitungan
  direset begitu ada permintaan yang berhasil (`noteRelaySuccess`).
- Ini kelas bug yang sama dengan insiden #79/#80: blacklist berbasis satu kegagalan.

### Alat bantu baru
`GET /api/diag?url=<https://…mm.oxygen.id/…>` → JSON `{status, contentType, bytes, ms, sha1, head}`; hanya host `*.mm.oxygen.id` yang diizinkan. Dipakai untuk memastikan segmen benar-benar terambil dari server, bukan hanya manifestnya.

## 13. Bukti tambahan: jalur Vercel ke Oxygen memang tertutup (11 Des 2026)

Diukur berulang dari production:

| Jalur | Hasil |
| --- | --- |
| `GET /api/diag?url=…/hls/sctv/index.m3u8` (Vercel mengambil sendiri) | `status 0`, **Network connection lost**, ~945 ms — dua kali berturut-turut |
| `GET https://lively-meadow-c248.puraputra04.workers.dev/?url=…` (Worker) | **200**, `#EXT-X-MEDIA-SEQUENCE` bergerak (91 → 3939), segmen baru |

Konsekuensinya: **relay same-origin `/api/relay` di Vercel tidak boleh dipakai untuk host Oxygen.**
Sebelumnya Worker yang ditandai bermasalah (satu reset) membuat `resolveEdgeRelayUrl`
jatuh ke `/api/relay` Vercel — jalur yang selalu gagal untuk Oxygen — sehingga siaran
mati setelah beberapa detik dan tidak pulih.

Perbaikan:
- `resolveEdgeRelayUrl()`: bila target adalah host Oxygen, Worker **selalu** dipilih,
  termasuk saat sedang ditandai bermasalah (jalur Vercel pasti gagal, bukan alternatif).
- `getBackupEdgeRelayUrl()`: tidak ada cadangan Vercel untuk host Oxygen.
- Dikunci `tests/unit/oxygen-relay-routing.test.mjs`.

Catatan: langkah yang **ditolak** — mengirim header `x-real-ip` atau memalsukan
`User-Agent`/`Referer` (spoofing IP/identitas untuk melewati pembatasan CDN). Itu
melanggar batas yang sudah disepakati dan tidak akan mengubah IP keluar sama sekali.

## 14. Satu domain relay = satu titik mati (11 Des 2026)

Di build GitHub Pages (`putra1996.github.io/Free-TV/`), `/api/relay` tidak ada, dan
relay Vercel cadangan hanya aktif kalau pengguna menyalakannya. Praktisnya seluruh
pemutaran bergantung pada satu domain: `lively-meadow-c248.puraputra04.workers.dev`.
Kalau ISP memblokir domain itu atau kuota Worker habis, **semua** kanal berhenti —
persis gejala "tidak ada channel yang bisa diputar" sementara status Online tetap
tampil (status bisa berasal dari pemindaian sebelumnya).

Perbaikan (`src/lib/https-relay.js`):
- `getBackupEdgeRelayUrl()` memberi build Pages pemilik repo relay Vercel
  (`https://free-tv-seven.vercel.app/api/relay`) sebagai **cadangan pemutaran**,
  tetap digerbangi `hasPagesRelayOption()` sehingga fork tidak ikut memakainya.
- Cadangan itu dipanggil dengan `&proxy=1` (sudah ada): Vercel memproses sendiri
  dan tidak mengalihkan kembali ke Worker yang sedang diblokir.
- Pemindaian status tetap **hanya** memakai Worker (`hasBackgroundProbeRelay`),
  supaya kuota Vercel tidak habis untuk hal yang tidak perlu.
- Host Oxygen tetap tanpa cadangan Vercel — jalur itu terukur selalu `Network
  connection lost` (bagian 13).

Dikunci `tests/unit/pages-relay-backup.test.mjs`.

### Alat ukur diperluas
`/api/diag` kini juga menerima host `*.dens.tv` (DensTV/MDTV) supaya segmen kanal
non-Oxygen bisa diukur dari server, bukan hanya manifestnya.

## 15. Relay menolak (403) ≠ kanal mati (11 Des 2026)

Console pengguna (GitHub Pages, 13 Des 23:35) memperlihatkan banjir:
`…workers.dev/…index.m3u8&probe=1 → 403`, `…&rewrite=0 → 403`, `520`, `530`,
lalu `free-tv-seven.vercel.app/api/relay…proxy=1&rewrite=0 → 502`.
Artinya: **relay kita sendiri yang menolak**, bukan kanal SCTV yang mati.

Sebelumnya penolakan itu tidak dibedakan, sehingga:
- aplikasi terus mengulang gateway yang sama,
- kanal ditandai **Offline** padahal yang gagal adalah jalur bantuan.

Perbaikan (`src/lib/https-relay.js`):
- Respons `{ok:false}` JSON 4xx dari relay kita (`jsonError` Worker/Vercel) kini
  ditandai `relayRefused`, dihitung sebagai kegagalan relay (aturan 3× dalam
  2 menit), lalu **fallback** ke gateway lain.
- `isRelaySideFailure()` menganggap `relayRefused` sebagai masalah relay, jadi
  status kanal tidak ikut jadi Offline.

### Cara memisahkan penyebab dari browser
Buka Console di halaman aplikasi dan jalankan:

```js
fetch('https://lively-meadow-c248.puraputra04.workers.dev/?ping=1')
  .then(r => r.text().then(t => console.log(r.status, t)))
```

- `200 {"ok":true…}` → relay menerima origin Anda; 403 pada kanal berasal dari
  target/host, bukan relay.
- `403 {"ok":false,"error":"Origin tidak diizinkan…"}` → yang salah allowlist
  origin di Worker yang **ter-deploy** (versi lama) → deploy ulang `worker/index.js`.
- `429/1015` atau halaman Cloudflare → kuota harian Worker habis (paket gratis
  100.000 permintaan/hari).

## 16. cdn3-reg2 mati, bukan SCTV-nya (11 Des 2026)

Console pengguna menunjukkan `?ping=1` **200 `{"ok":true,"relay":"tivora-workers"}`** —
relay menerima origin pengguna. Jadi 403 bukan soal allowlist/kuota. Yang gagal
adalah jalur proxy ke **`cdn3-reg2.mm.oxygen.id`**:

| Uji | Hasil |
| --- | --- |
| Worker → `cdn3-reg2…/hls/sctv/index.m3u8` | gagal (403 dari host) |
| Vercel `/api/diag` → host yang sama | `status 0` — *Network connection lost* |
| Worker → `cdn1-reg2…` | 200 |
| Worker → `cdn2-reg2…` | 200 |
| Worker → `cdn4-reg2…` | 200 |

Kartu SCTV menampilkan "Sumber: cdn3-reg2.mm.oxygen.id" — persis host yang mati.

Perbaikan: 9 katalog `public/katalog/*.json` + 9 `*.m3u` memakai `cdn2-reg2` untuk
varian **Reg2-B** (menggantikan `cdn3-reg2`). Empat varian SCTV tetap ada dengan
host berbeda. Dikunci `tests/unit/sctv-server-variants.test.mjs`.

Pelajarannya: **CDN Oxygen per node bisa mati sendiri-sendiri.** Kalau satu varian
gagal 403 sementara `?ping=1` sehat, periksa host-nya, bukan relay-nya.

## 17. Audit mendalam: karantina DRM + sumber lokal baru (11 Des 2026)

### Karantina siaran ber-DRM
`lib/playlist.mjs` menambahkan aturan karantina permanen: URL bertanda
`cenc.mpd` (Amazon IVS/Nitro) atau jalur `/drm/….(mpd|m3u8)`.
Bukti: manifest `otte.live.fly.ww.aiv-cdn.net/.../cenc.mpd` memuat PSSH Widevine
`prls.atv-ps.amazon.com` — butuh lisensi Amazon Prime, mustahil diputar.

`node scripts/prune-catalog.mjs` membuang **168 entri**; katalog turun
5224 → **5056 kanal**, `drm-encrypted` di audit 1 → **0**, pemblokir **0**.
Ambang tes Deep Audit (Bone TV ≥ 1200 → 1100, Geulis ≥ 1300 → 1200,
Live Event ≥ 25 → 20) disesuaikan dengan hitungan jujur, bukan dikembalikan.

### Label DRM di pemutar
`playback-engine.js` memberi pesan khusus: *"Siaran ini dilindungi DRM
(Widevine). Butuh lisensi resmi penyedia."* — untuk playlist yang menempel
sumber ber-Widevine, bukan pesan "coba lagi" yang menyesatkan.

### Sumber publik baru tanpa header palsu
`api/iptvorg.js` → `GET /api/iptvorg?src=id` meneruskan daftar Indonesia dari
repo publik `iptv-org/iptv` setelah disaring `filterHonestPlaylist`
(Referer/Origin palsu & DRM dibuang). Entri impor manual: **TV Lokal (iptv-org)**.

### Status
`npm test` **363/363** · eager 147.444 B gzip (margin 12) · Player 81.879 B ·
`audit:playability` 5017 ok / 39 unknown-kind (radio) / **0 pemblokir**.

## 18. Kenapa perbaikan katalog tidak sampai ke perangkat (11 Des 2026)

Gejala: katalog bundel sudah memakai `cdn2-reg2`, tetapi SCTV di perangkat
pengguna tetap gagal. Sebabnya: `migrateStoredSources()` mengembalikan daftar
kanal tersimpan apa adanya (`sanitizeStoredChannelsForStatic`) dan **tidak**
membaca ulang URL dari katalog bundel. Jadi perangkat yang pernah menyimpan
`cdn3-reg2` akan terus memakainya selamanya.

Perbaikan: `repairStoredUrl()` di `src/lib/library.js` menulis ulang host mati
(`cdn3-reg2.mm` → `cdn2-reg2.mm`) setiap kali sumber tersimpan dimuat. Kanal lain
tidak tersentuh. Dikunci `tests/unit/stored-url-repair.test.mjs`.

Verifikasi hidup saat PR dibuat (jalur Worker, sama seperti browser):

| Varian | Manifest |
| --- | --- |
| `cdn1-reg2` (Reg2) | 200, `#EXT-X-MEDIA-SEQUENCE: 1357` |
| `cdn1-reg3` (Reg3) | 200, `1365` |
| `cdn1-reg4` (Reg4) | 200, `1365` |
| `cdn2-reg2` (Reg2-B) | 200 |

## 19. Keadaan terkunci (19 Des 2026)

SCTV **berjalan** lewat 4 host Oxygen (`cdn1-reg2`, `cdn1-reg3`, `cdn1-reg4`,
`cdn2-reg2`) lewat relay Cloudflare. Vercel tidak bisa menjangkau Oxygen
("Network connection lost") sehingga **jangan** menambah jalur Vercel untuk host ini.

`tests/unit/sctv-lock.test.mjs` mengunci:
- keempat host wajib ada di semua playlist bundel;
- `cdn3-reg2` / `cdn5-reg2` tidak boleh muncul lagi;
- pemetaan pemulihan `cdn3-reg2.mm` → `cdn2-reg2.mm` di data tersimpan tetap ada.

Mengubah salah satunya = tes gagal. Itu disengaja: dua kali perbaikan sebelumnya
hilang karena tidak ada yang menjaganya.
