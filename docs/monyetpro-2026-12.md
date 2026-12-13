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

## Yang diterapkan

1. **Sumber otomatis `Unifi TV`** — ditambahkan ke daftar preset
   (`API_PRESET_SOURCES` di `src/lib/library.js`), menunjuk
   `https://free-tv-seven.vercel.app/api/monyetpro?src=unifi`. Ikut ter-seed di
   **GitHub Pages maupun Vercel** karena hanya berupa entri di repo; isinya
   diambil runtime dari endpoint yang sama.
2. **Endpoint `api/monyetpro.js`** — `?src=<kunci>` / `?src=all` / `?audit=1`.
   Baris `#KODIPROP` (ClearKey) diteruskan apa adanya; satu percobaan ulang bila
   sumber menjawab 403 acak; semua kegagalan tetap `200` + M3U valid.
3. **Entri cepat** di dialog impor: Unifi TV kini menunjuk endpoint sendiri
   (yang lain tetap URL asli sebagai catatan).

## Detail playlist Unifi (terverifikasi)

- 68 kanal, grup `UNIFI TV | MALAYSIA` (TV1, TV2, TV3, DidikTV KPM, 8TV, TV9, Salam HD, TV AlHijrah, …).
- Semua **DASH `.mpd` + ClearKey** (`inputstream.adaptive.license_type=org.w3.clearkey`) dan membawa `#EXTVLCOPT:http-user-agent`.
- URL stream **bertanda tangan** `?hdntl=st=…~exp=…~hmac=…` yang kedaluwarsa ±24 jam. Karena itu kanal ini **tidak boleh** disalin ke katalog bundel (akan basi dalam sehari); harus diambil runtime, dan itulah yang dilakukan sumber preset + endpoint.
- Setiap `#EXTINF` membawa atribut `vpn="malaysia"` → sebagian kanal mungkin hanya jalan dari IP Malaysia.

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
