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
| `scripts/sync-tvstream.mjs` | Mengambil JSON lalu menulis `public/live/tvstream.m3u`. Kalau tidak ada laga di jendela waktu, playlist lama dipertahankan (tidak menimpa dengan daftar kosong). |
| `.github/workflows/live-events-tvstream.yml` | Menjalankan skrip tiap 15 menit (`workflow_dispatch` juga tersedia) dan meng-commit hasilnya bila berubah. |
| `public/live/tvstream.m3u` | Playlist hasil generate, disajikan GitHub Pages **dan** raw.githubusercontent.com. |
| `src/components/ImportDialog.jsx` | Entri satu-ketuk **Live Event TVStream** di dialog "Tambah playlist → Dari URL". |

URL playlist: `https://raw.githubusercontent.com/Putra1996/Free-TV/main/public/live/tvstream.m3u`

## 3. Kenapa tidak masuk katalog bundel (`public/katalog`)

- `EXAMPLE_SOURCES` diuji ketat: URL wajib mirror same-origin, berkas lokal wajib
  ≥100 kanal, dan panjang daftar dipatok 11. Feed ini berganti harian dan bukan
  mirror statis.
- Berkas di `public/katalog` juga ikut `audit:catalog` dan `audit:playability`.
  Menaruhnya di `public/live/` menjaga audit katalog tetap bersih (host
  `tvstreamindonesia.my.id` bukan host statis yang "bersih" menurut
  `UNSAFE_STATIC_HOST_RE`, jadi pemutarannya memang harus lewat relay).

## 4. Riwayat: endpoint Vercel yang gagal

Percobaan pertama memakai fungsi edge `api/tvstream` di Vercel. Di production
endpoint itu menjawab **HTTP 500** dan penyebabnya tidak bisa dibaca dari luar
(preview deployment terproteksi, log runtime tidak terekspos). Fungsi itu
**dihapus** dan diganti jalur statis + GitHub Actions di atas, yang bisa
diverifikasi langsung dari berkas hasil generate.

## 5. Verifikasi

- `npm test` hijau (tes `tests/unit/tvstream-m3u.test.mjs`): pemetaan entri,
  batas jendela kick-off, payload kosong/rusak, sanitasi tanda kutip & baris baru,
  cap waktu WIB.
- Relay Worker bisa mengambil endpoint pertandingan:
  `?probe=1&url=<live-stream>` → `200` dengan `#EXTM3U`.
- `public/live/tvstream.m3u` diverifikasi setelah workflow pertama berjalan
  (lihat commit bot "chore(live-event): perbarui playlist TVStream Indonesia").

## 6. Batasan jujur

- Saat ronde ini dikerjakan tidak ada laga berjalan ("Live 0 · Jadwal 59"), jadi
  **segmen video live belum pernah teruji**; yang terbukti baru manifest playlist
  lewat relay.
- Kalau situs sumber memblokir rentang IP relay (Worker/Vercel) saat siaran
  berjalan, kanal akan gagal dengan pesan jujur di pemutar, dan Server 2–4 bisa
  dicoba.
- Playlist bergantung pada bentuk API pihak ketiga; kalau berubah, skrip akan
  mempertahankan playlist lama dan menandainya di log Actions.
