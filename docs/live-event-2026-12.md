# Live Event: multi-sumber, kompetisi, dan failover antar server

_Catatan rilis Desember 2026 — pendamping `docs/audit-kanal-2026-11.md`._

## 1. Apa yang berubah

Sebelum ronde ini halaman **Live Event** praktis hanya berisi daftar sepak bola
dari server Vietnam (Xoilac) plus sisa listing bertanggal dari Bone TV, Goblog TV,
dan Geulis TV yang sebagian disembunyikan karena tanggalnya dianggap tidak bisa
diverifikasi.

Sekarang:

- **Semua listing bertanggal dari Bone TV, Goblog TV, dan Geulis TV** dinilai
  memakai jendela waktu, bukan dibuang mentah-mentah. Listing tampil bila kickoff
  yang tertulis di namanya masih masuk jendela aman (lihat §2).
- **Server 1..N / Nhà Đài 1..N** dari satu pertandingan dianggap satu siaran:
  tombol server di pemutar dan failover otomatis bekerja antarserver, termasuk
  bila servernya berasal dari repo berbeda.
- **Filter kompetisi** baru di halaman Live Event: Bola Voli Korea, Badminton,
  Timnas Indonesia, Liga Champions, Liga Inggris, Serie A, La Liga, Bundesliga,
  Liga 1 Indonesia, MLS, dan Liga Arab (Saudi). Tab yang belum punya server tetap
  tampil dengan hitungan `0` dan penjelasan, jadi tidak terlihat seperti bug.
- **Urutan kartu** di halaman Live Event: pertandingan yang sedang berjalan dulu,
  lalu kickoff terdekat, lalu kanal olahraga biasa.

## 2. Aturan tampil listing bertanggal (tidak berubah sifatnya)

`lib/live-events.mjs` membaca tiga gaya label yang dipakai playlist:

| Gaya | Contoh |
| --- | --- |
| Awalan dalam kurung | `[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)` |
| Awalan jam | `01:00 26/07 Standard Liège vs Juventus` |
| Akhiran | `Standard Liège vs Juventus \| 01:00 26/07` |

Jendela tampil: **7 jam sebelum kickoff sampai 7 hari sesudahnya**, dengan durasi
acara 3 jam. Tanggal mustahil (`30/02`), jam tidak valid (`25:00`), dan listing
tanpa tanggal (`[NFL] Saints at Bengals`, `Asian Games 2026 1`) tetap
**disembunyikan**. Listing seperti ini **tidak** diberi `eventStart`/`eventEnd`
palsu: aplikasi tidak pernah mengklaim tahu jam tayang sebenarnya, dan UI tetap
menyebutnya jadwal tentatif.

Hasil audit lokal (7 Desember 2026): dari 164 kanal Live Event, **89 tampil** dan
**75 disembunyikan** (53 tanpa tanggal + 19 jadwal Juli yang sudah kedaluwarsa +
3 tanggal lain di luar jendela). Sebelumnya 88/76.

## 3. Kunci identitas & failover

| Fungsi | Fungsi kunci | Catatan |
| --- | --- | --- |
| `liveEventTeamsKey(name)` | buang tanggal, penanda `(Server N)`, `(LIVE)`, `(Nhà Đài N)`, kualitas | `pakhtakor vs tractor s c` |
| `liveEventFixtureKey(channel)` | tim + tanggal/jam | `pakhtakor vs tractor s c#12-07T20:45` |
| `liveEventGroupKey(channel)` | `event:<tim>` | dipakai `Player.jsx` sebagai kunci grup server |

`canFailoverBetweenChannels` (di `lib/playlist.mjs`) sekarang mengizinkan failover
antar-server **hanya** bila `sameLiveEventBroadcast` benar: tim sama, dan waktu
sama **atau** salah satu pihak punya penanda server. Dua listing dengan nama
identik tanpa tanggal dan tanpa penanda server tetap **ditolak** — aturan lama
yang dijaga `tests/unit/catalog-identity-audit.test.mjs` tidak dilonggarkan.

Uji nyata pada katalog: 14 grup pertandingan, 11 di antaranya punya lebih dari
satu server. Contoh `Kashiwa Reysol vs Công An Hà Nội` → 4 server, 3 lolos
failover; `Pohang Steelers vs Shanghai Port` → 2 server, 1 lolos. Pasangan NHL
yang namanya identik di tiga repo tetap tidak dianggap satu siaran karena tidak
ada bukti server/waktu — sengaja dibiarkan demi keamanan identitas.

## 4. Peta kompetisi → kanal penyiar

| Kompetisi | Pola nama/grup | Kanal penyiar (carrier) | Jumlah di katalog |
| --- | --- | --- | --- |
| Bola Voli Korea | `voli`, `kovo`, `v-league`, `Red Sparks`, `Korean Air`, `Megawati`, `Boy Arnes` | SPOTV, KBS N Sports, MBC Sports, SBS Sports | 13 |
| Badminton | `badminton`, `bwf`, `all england`, `thomas/uber/sudirman cup` | SPOTV | 13 |
| Timnas Indonesia | `timnas`, `piala aff`, `sea games`, `Indonesia vs/u-xx` | — | 1 |
| Liga Champions | `champions league`, `ucl`, `uel`, `europa`, `conference` (AFC/Concacaf ditolak) | DAZN, Sony Ten | 7 |
| Liga Inggris | `premier league`, `epl` (lacrosse ditolak) | Now Sport EPL, Sky Sports PL | 15 |
| Serie A | `serie a`, `liga italia` | DAZN/beIN (grup Serie A) | 9 |
| La Liga | `la liga`, `liga spanyol` | DAZN LaLiga, Sky Sport LaLiga | 14 |
| Bundesliga | `bundesliga` | Sky Sport Bundesliga, beIN | 4 |
| Liga 1 Indonesia | `liga 1/2`, `BRI Liga`, `Pegadaian Championship` | — | 1 |
| MLS | `mls`, `inter miami` | Inter Miami CF (MLS) | 1 |
| Liga Arab (Saudi) | `saudi pro league`, `roshn`, `king cup`, `al nassr/ittihad/hilal/ahli/...` | SSC 1–5 + SSC Extra 1–3 | 24 |

Beberapa pola sengaja **tidak** dipakai karena terbukti salah sasaran di katalog:

- `garuda` → menangkap **Garuda TV** (stasiun), bukan Timnas.
- `saudi` sendirian → menangkap grup "Saudi Arabia" yang isinya film dan berita.
- `champions league` tanpa pengecualian → menangkap **AFC Champions League Elite**.
- `premier league` tanpa pengecualian → menangkap **Premier League Lacrosse**.

## 5. Bukti yang benar-benar diperiksa

| Sumber | Cara periksa | Hasil |
| --- | --- | --- |
| `https://1601580044.rsc.cdn77.org/live/_jcn_/amls:PALMIAMI/playlist.m3u8` | manifest dibaca langsung | **Hidup**: master 1080p (AVC + AAC), `chunklist.m3u8` berisi segmen berjalan (`media-…_2217.ts` dst.). Ditambahkan ke `public/katalog/olahraga.m3u` sebagai `Inter Miami CF (MLS)`. |
| SSC 1–5 / SSC Extra 1–3 (`ssc-*-enc.edgenextcdn.net`) | sudah ada di katalog Geulis/Bone; URL `.mpd` | **Belum terbukti hidup di lingkungan ini**; relay produksi menolak fetch dari sandbox. Kanal tetap ditampilkan sebagai entri katalog dan bisa diperiksa pengguna lewat **Pengaturan → Audit kesehatan kanal**. |
| SPOTV / SPOTV 2 (`cdn.useetv.com`, Vision+ clearkey) | sudah ada di katalog Geulis/Bone | Sama seperti di atas: keberadaan entri ≠ bukti tayang. |
| SPOTV/Voli TV lewat Worker Vidio (`gangbangbonetv…play.m3u8?id=…`) | daftar playlist komunitas | **Tidak ditambahkan**: butuh header `User-Agent` khusus dan proxy pihak ketiga; tanpa bukti tayang, menambahkannya justru menciptakan kartu mati. |
| KBS N Sports / MBC S Sports / SBS Sports | pencarian iptv-org `streams/kr.m3u` | Tidak ada kanal resmi; hanya `KBS World`. |

## 6. Batas yang masih berlaku

1. **Judul tidak sama dengan siaran.** Nama pertandingan di playlist komunitas
   adalah label, bukan jadwal resmi. Aplikasi menandainya sebagai jadwal tentatif.
2. **Cakupan voli Korea & badminton bergantung pada SPOTV.** Tanpa SPOTV yang
   benar-benar tayang, tab kompetisi menampilkan `0` beserta penjelasan — bukan
   error.
3. **MLS hanya kanal klub Inter Miami**; belum ada kanal pertandingan MLS penuh.
4. **DRM/CORS penyedia** tetap bisa menggagalkan pemutaran meski kanal "ada".
   Gunakan Audit kesehatan kanal untuk memisahkan kegagalan server penyedia dari
   bug aplikasi.

## 7. Tes yang menjaga ronde ini

- `tests/unit/live-events.test.mjs` — parser waktu (termasuk `30/02` dan `25:00`),
  jendela tentatif, pergantian tahun, identitas server, failover, klasifikasi
  kompetisi (termasuk penolakan AFC/lacrosse/Garuda TV/grup "Saudi Arabia"),
  dan urutan kartu.
- `tests/unit/community-events.test.mjs`, `tests/unit/programme-guide.test.mjs` —
  aturan lama: listing komunitas bertanggal **tidak** boleh punya
  `eventStart`/`eventEnd`, dan daftar tanggal mustahil harus tetap tersembunyi.
- `tests/unit/ui-overhaul-audit.test.mjs` — chunk `Player` tetap di bawah 80 KB.
