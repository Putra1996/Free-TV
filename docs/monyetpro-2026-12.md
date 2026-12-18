# Playlist MonyetPro (baru.pw) — hasil audit & penerapan

## Ringkasan hasil audit server (11 Des 2026)

Endpoint `GET /api/monyetpro?audit=1` mengambil ketujuh playlist dari sisi server
dengan UA jujur (`Tivora/2.4 (+https://free-tv-seven.vercel.app)`), bukan
menyamar sebagai browser.

| Kunci | URL | Status | Isi |
| --- | --- | --- | --- |
| `unifi` | `baru.pw/unikk.php` | **200** | 59.711 byte, **68 kanal**, semua **DASH `.mpd`** dengan **136 baris `#KODIPROP` ClearKey** |
| `vision` | `baru.pw/uwek.php` | **403** | — |
| `starhub` | `baru.pw/ngehub.php` | **403** | — |
| `event-stan` | `baru.pw/stuni.php` | **403** | — |
| `event-starhub` | `baru.pw/oger.php` | **403** | — |
| `event-rbtv` | `baru.pw/rbe.php` | **403** | — |
| `event-vision` | `baru.pw/ogeir.php` | **404** | — |

Artinya hanya **Unifi** yang bisa diambil dari server. Enam sisanya menolak
semua pengambil non-browser (403/404) — sudah dicoba lewat Worker, `/api/relay`,
`r.jina.ai`, allorigins, dan codetabs.

## Yang diterapkan (setelah koreksi)

1. **Endpoint `api/monyetpro.js`** — `?src=<kunci>` / `?src=all` / `?audit=1`.
   Baris `#KODIPROP` (ClearKey) dan `#EXTVLCOPT` diteruskan apa adanya; satu
   percobaan ulang bila sumber menjawab 403 acak; semua kegagalan tetap `200`
   + M3U valid.
2. **Entri cepat manual** di dialog impor (`src/lib/extra-sources.js`, chunk
   malas): Unifi TV menunjuk endpoint sendiri, enam lainnya ke URL asli.

### Koreksi 11 Des 2026 — sumber Unifi TIDAK lagi ter-seed otomatis

Versi pertama menjadikan Unifi sebagai preset yang ikut ter-seed. Setelah itu
SCTV dilaporkan **tidak bisa diputar padahal sebelumnya lancar**. Pemicunya
masuk akal: 68 kanal Unifi semuanya DASH + ClearKey + `#EXTVLCOPT` user-agent
(header terkunci) dan sebagian butuh IP Malaysia, sehingga jalur relay/health
dipenuhi percobaan yang gagal — sementara SCTV **bergantung pada relay yang
sama** (Oxygen butuh relay). Perubahan itu **dikembalikan**: seed kembali hanya
9 mirror bundel (`REQUIRED_PRESET_SOURCES`), dan `tests/unit/preset-sources-guard.test.mjs`
mengunci agar sumber pihak ketiga tidak masuk jalur seed lagi.

Catatan bukti: saat dilaporkan, server SCTV sendiri **sehat** —
`/api/relay?url=https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8` menjawab
200 dengan manifest bergulir (`#EXT-X-MEDIA-SEQUENCE` naik). Jadi yang bermasalah
jalur aplikasi, bukan kanalnya.

## Batasan jujur

- **68 kanal Unifi berformat DASH + ClearKey.** Aplikasi memuat Shaka Player
  (chunk malas) dan parser mengenali ClearKey, tapi pemutaran DASH+ClearKey
  belum diuji di browser sungguhan dari sandbox ini — yang terbukti baru bahwa
  playlist-nya terambil utuh dan kuncinya ikut terkirim.
- Enam playlist lain tidak bisa dipakai dari server; dari browser pengguna
  peluangnya lebih besar (UA + Referer asli), tapi tidak ada jaminan.
- Jumlah kanal katalog bundel (5.226) **tidak** berubah karena Unifi diambil
  runtime, bukan disalin ke `public/katalog/`. Angka kanal di hub bertambah
  setelah sumber ini tersinkron.
- Sumber milik pihak ketiga; bisa ditutup kapan saja.

## Playlist "INDONESIA FAV. CHANNEL (by: WINDO ZALMI)" (11 Des 2026)

Sumber: `https://pastebin.com/raw/bG4jBsYn` → diteruskan lewat `GET /api/windozalmi`.

Penyaringan ada di `lib/playlist-honest.mjs` (`filterHonestPlaylist`) dan berjalan
di server, bukan di klien:

| Aturan | Alasan |
| --- | --- |
| Buang entri dengan `http-referrer` / `http-origin` / `#EXTHTTP` / `stream_headers` | memalsukan Referer/Origin ke RCTI+, Vision+, Vidio, detik, dens.tv |
| Buang entri dengan `license_key` / `license_type=com.widevine` | kunci DRM dari server pihak ketiga (`bandeltv.xyz`, `l3v3.maling.pl`, …) |
| Pertahankan entri HLS biasa (mis. `op-flashcon-digdayahd-1.dens.tv`) | bisa diputar apa adanya |

Baris User-Agent tidak diteruskan ke keluaran (aplikasi tidak pernah mengirim UA
palsu), tetapi juga tidak dijadikan alasan membuang entri — kanal seperti itu akan
gagal sendiri saat diperiksa dan berstatus Offline.

Endpoint selalu `200` dengan M3U valid, plus header:
`X-Tivora-Channels`, `X-Tivora-Skipped`, `X-Tivora-Skipped-Reason`, dan
`X-Tivora-Error` bila pengambilan sumber gagal.

Entri impor manualnya: `src/lib/extra-sources.js` → "Indonesia FAV (WINDO)".
