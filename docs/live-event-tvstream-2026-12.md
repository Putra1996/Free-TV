# Live Event TVStream Indonesia (Des 2026)

## 1. Dari mana datanya

`tvstreamindonesia.my.id` tidak punya file `.m3u`. Yang tersedia:

- `GET https://tvstreamindonesia.my.id/api/matches` → JSON daftar pertandingan
  (`matchId`, `matchTime`, `status`, `leagueName`, `home/awayName`, `liveList[]`).
- `GET https://tvstreamindonesia.my.id/api/live-stream?matchId=<id>&serverIndex=0..3`
  → manifest HLS server tersebut (kosong `#EXT-X-ENDLIST` sebelum kick-off,
  terisi saat siaran berjalan).

## 2. Yang ditambahkan

| Berkas | Isi |
| --- | --- |
| `lib/tvstream.mjs` | Pengubah JSON → M3U. Satu pertandingan = sampai 4 entri server, `group-title="Live Event \| LIVE/UPCOMING \| <liga>"`, `tvg-start`/`tvg-expire` dari kick-off (WIB), `tvg-logo` dari liga. Hanya laga live atau kick-off −2 jam s/d +48 jam. |
| `api/tvstream.js` | Endpoint edge `GET /api/tvstream` (CORS `*`, cache 60 detik). Semua kegagalan (fetch, timeout, status non-200) tetap dijawab playlist M3U valid `200` + `X-Tivora-Error`, jadi aplikasi tidak pernah menerima error HTTP dari sumber ini. |
| `src/components/ImportDialog.jsx` | Entri satu-ketuk **Live Event TVStream** di dialog "Tambah playlist → Dari URL". |
| `scripts/sync-tvstream.mjs` | Opsional/manual: menulis snapshot ke `public/live/tvstream.m3u` (tidak dipakai aplikasi secara default). |

URL yang dipakai aplikasi: `https://free-tv-seven.vercel.app/api/tvstream`
(segarkan tiap 60 detik, jadi jadwal selalu ikut situs sumber).

## 3. Kenapa tidak masuk katalog bundel (`public/katalog`)

- `EXAMPLE_SOURCES` diuji ketat: URL wajib mirror same-origin, berkas lokal wajib
  ≥100 kanal, panjang daftar dipatok 11. Feed ini berganti tiap hari dan bukan
  mirror statis.
- Berkas di `public/katalog` juga ikut `audit:catalog` + `audit:playability`.
  Menjaga feed ini terpisah membuat audit katalog tetap bersih (host stream
  `tvstreamindonesia.my.id` memang bukan host statis "bersih" menurut
  `UNSAFE_STATIC_HOST_RE`, jadi pemutarannya harus lewat relay).

## 4. Catatan penyelidikan

Selama pengerjaan, `fetch_page` melaporkan **HTTP 500** untuk `/api/tvstream`.
Ternyata itu **bukan** error Vercel: alat tersebut tidak bisa merender respons
`Content-Type: audio/x-mpegurl`. Verifikasi lewat relay Worker
(`?probe=1&url=<endpoint>`) mengembalikan `200` dengan playlist lengkap:
entri `[11/12 11:30] GMSC vs Waves FC (Server 1–4)`, dst., termasuk
`group-title`, `tvg-start`, `tvg-expire`, dan `tvg-logo`. Endpoint statis
pembanding (`#EXTM3U # static-ok`) juga `200` lewat jalur yang sama.

## 5. Verifikasi

- `npm test` hijau (7 tes di `tests/unit/tvstream-m3u.test.mjs`): pemetaan entri,
  batas jendela kick-off, payload kosong/rusak, sanitasi tanda kutip & baris baru,
  cap waktu WIB, endpoint (CORS + `X-Tivora-Matches`), dan fallback saat sumber
  mati.
- Playlist live diambil dari production lewat relay Worker: `200`, ratusan entri.
- Relay juga berhasil mengambil endpoint pertandingan
  (`?probe=1&url=<live-stream>` → `#EXTM3U`).
- `audit:dom` shell 465 · `audit:playability` 0 pemblokir · `audit:catalog`
  5226 entri / 0 konflik · eager 147.380 byte gzip · `Player-*.js` 81.902 byte.

## 6. Batasan jujur

- Saat ronde ini dikerjakan tidak ada laga berjalan ("Live 0 · Jadwal 59"), jadi
  **segmen video live belum pernah teruji**; yang terbukti barulah manifest
  playlist lewat relay.
- Kalau situs sumber memblokir rentang IP relay (Worker/Vercel) saat siaran
  berjalan, kanal akan gagal dengan pesan jujur di pemutar; Server 2–4 bisa
  dicoba.
- Playlist bergantung pada bentuk API pihak ketiga; kalau berubah, endpoint
  mengembalikan playlist kosong yang valid (bukan error) sampai builder
  disesuaikan.
