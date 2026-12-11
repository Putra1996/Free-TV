# Live Event TVStream Indonesia (Des 2026)

## 1. Apa yang ditambahkan

Situs `tvstreamindonesia.my.id` tidak punya file `.m3u`. Isinya:

- `GET https://tvstreamindonesia.my.id/api/matches` → JSON daftar pertandingan
  (`matchId`, `matchTime`, `status`, `leagueName`, `home/awayName`, `liveList[]`).
- `GET https://tvstreamindonesia.my.id/api/live-stream?matchId=<id>&serverIndex=0..3`
  → manifest HLS untuk server tersebut (kosong dengan `#EXT-X-ENDLIST` sebelum
  kick-off, terisi saat siaran berjalan).

Karena itu ditambahkan dua hal:

| Berkas | Isi |
| --- | --- |
| `lib/tvstream.mjs` | Pengubah JSON → M3U. Satu pertandingan = sampai 4 entri server, `group-title="Live Event \| LIVE/UPCOMING \| <liga>"`, `tvg-start`/`tvg-expire` dari jam kick-off (WIB), `tvg-logo` dari liga. Hanya pertandingan live atau kick-off dalam ±2 jam ke belakang s/d 48 jam ke depan. |
| `api/tvstream.m3u.js` | Endpoint edge Vercel `GET /api/tvstream.m3u` yang mengambil JSON lalu menyajikan M3U (`Cache-Control: s-maxage=60`). CORS `*` supaya bisa dibaca aplikasi di GitHub Pages. Kalau situs sumber mati, yang dikembalikan tetap playlist M3U valid (kosong) plus header `X-Tivora-Error` — aplikasi tidak ikut error. |

Di aplikasi, feed ini muncul di dialog **Tambah playlist → Dari URL** sebagai
entri **Live Event TVStream**, satu ketuk untuk memasukkan
`https://free-tv-seven.vercel.app/api/tvstream.m3u` sebagai sumber.

## 2. Kenapa tidak otomatis masuk katalog bundel

`EXAMPLE_SOURCES` (repo bundel) diuji ketat: URL wajib mirror
`https://putra1996.github.io/Free-TV/public/katalog/<slug>.m3u`, file lokal wajib
ada dengan ≥100 kanal, dan `EXAMPLE_SOURCES.length` dipatok 11. Feed TVStream
berganti tiap hari dan bukan mirror statis, sehingga memasukkannya ke daftar itu
akan memalsukan invarian tersebut.

Menambah *seed* otomatis di `src/lib/library.js` juga memakan anggaran bundel
eager yang saat ini tersisa **±72 byte**: heuristik seed + konstanta + pemeriksaan
host ≈ 90–120 byte gzip. Pilihannya: menurunkan kualitas teks UI lebih jauh, atau
satu ketukan di dialog. Untuk ronde ini dipilih yang kedua; kalau diinginkan
otomatis, langkah berikutnya adalah memindahkan seed event ke modul malas dan
memangkas anggaran lain lebih dulu.

## 3. Verifikasi

- `npm test` **323/323** (7 tes baru di `tests/unit/tvstream-m3u.test.mjs`):
  pemetaan entri, batas jendela kick-off, payload kosong/rusak, sanitasi tanda
  kutip & baris baru, cap waktu WIB, handler (CORS, `X-Tivora-Matches`), dan
  perilaku saat situs sumber mati.
- Relay Worker bisa mengambil endpoint pertandingan:
  `?probe=1&url=<live-stream>` → `200` dengan `#EXTM3U` (kosong sebelum kick-off,
  sesuai jadwal).
- `audit:dom` shell 465 · `audit:playability` 0 pemblokir · `audit:catalog`
  5226 entri / 0 konflik · `Player-*.js` 81.902 byte · eager 147.384 byte gzip.

## 4. Batasan jujur

- Belum ada pertandingan yang sedang live saat ronde ini dikerjakan
  ("Live 0 · Jadwal 59"), jadi **segmen video live belum pernah teruji** — yang
  terbukti baru manifest playlist-nya lewat relay.
- Kalau situs sumber memblokir rentang IP Worker/Vercel saat siaran berjalan,
  kanal akan gagal dengan pesan jujur di pemutar (bukan diam), dan server
  cadangan 2–4 bisa dicoba.
- Playlist ini bergantung pada situs pihak ketiga; kalau API-nya berubah bentuk,
  `buildTvstreamPlaylist` akan mengembalikan playlist kosong sampai disesuaikan.
