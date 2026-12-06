# Relay cadangan: pilihan gratis dan stabil (Desember 2026)

Relay dibutuhkan karena perangkat TV dan browser tidak bisa mengirim `Referer`/`Origin`
ke CDN, dan banyak sumber masih `http://`. Relay yang dipakai harus **https, publik,
dan menyuntikkan header**. Yang paling menentukan bukan jumlah request, melainkan
**kuota egress (bandwidth)** — segmen video jauh lebih besar daripada jumlah request.

## Ringkasan pilihan (status Desember 2026)

| Layanan | Gratis | Egress / bandwidth | Cocok sebagai relay video | Catatan |
|---|---|---|---|---|
| **Cloudflare Workers** (relay utama sekarang) | 100.000 request/hari | **Tanpa biaya bandwidth** | ⭐⭐⭐ terbaik | Kuota harian dihitung per request, bukan GB. 10 ms CPU/request. |
| **Cloudflare Pages Functions** | Berbagi kuota 100.000/hari yang sama dengan Workers | Tanpa biaya bandwidth | – | **Bukan** kuota terpisah, jadi tidak menambah cadangan nyata. |
| **Vercel Hobby** (cadangan sekarang) | 1 juta edge request + 100 GB transfer | 100 GB/bulan | ⭐⭐ baik | Hanya untuk penggunaan non-komersial. |
| **Oracle Cloud Always Free** (VM ARM) | 4 OCPU / 24 GB RAM, **10 TB egress/bulan** | 10 TB | ⭐⭐⭐ terbaik | Perlu kartu untuk verifikasi, setup manual (Docker/Node + Caddy). |
| **Netlify Free** | 300 kredit/bulan | ±15 GB (20 kredit/GB) | ⭐ darurat saja | Satu proyek habis → semua proyek dipause. |
| **Deno Deploy** | 1 juta request + 20 GiB egress | 20 GiB | ⚠️ jangan | Deno bergabung ke Cloudflare (Okt 2026); **Deploy ditutup ± April 2027**. |
| **Val Town** | 100 rb run/hari | – | ⚠️ jangan | Wind-down: read-only Des 2026, layanan berhenti 10 Jan 2027. |
| **Koyeb** | – | – | ⚠️ jangan | Paket gratis ditarik untuk pengguna baru sejak Feb 2026. |
| **Render Free** | 750 jam/bulan | 5 GB/bulan | ❌ | Bandwidth terlalu kecil, instance tidur. |
| **Google Cloud Run free** | 2 juta request | ±1 GB | ❌ | Egress gratis terlalu kecil untuk video. |

## Rekomendasi praktis

1. **Tetap Cloudflare sebagai relay utama.** Bandwidth-nya gratis; yang terbatas hanya
   100.000 request/hari. Aplikasi sudah menghemat ini (cache status 4 menit, probe
   dijeda saat menonton, jalur langsung tanpa relay bila host mengizinkan).
2. **Cadangan gratis paling kuat: Oracle Cloud Always Free VM** dengan
   `deploy/relay-server.mjs` (10 TB/bulan). Ini satu-satunya opsi gratis yang sanggup
   menemani Cloudflare untuk banyak penonton.
3. **Cadangan kecil: Netlify Function** (memakai ulang `api/relay.js`) — cukup untuk
   pengalihan darurat, jangan diandalkan untuk banyak penonton.
4. Worker Cloudflare kedua **di akun berbeda** menambah kuota harian, tetapi perhatikan
   Ketentuan Layanan Cloudflare (satu akun per pengguna). Ini di luar kendali aplikasi.

## Cara memasang relay cadangan di aplikasi

**Pengaturan → Jembatan HTTPS & Relay Stream → Relay cadangan tambahan.**
Isi satu URL https per baris (maksimal 3). Urutan percobaan otomatis:

1. relay utama (Worker Cloudflare),
2. relay cadangan bawaan (Vercel),
3. **relay cadangan tambahan** (yang Anda isi),
4. gateway publik (allorigins, dsb.) sebagai jalan terakhir.

URL yang didukung: `https://relay.contoh.com` atau dengan placeholder
`https://relay.contoh.com/play/{url}`.

## Resep: Oracle Cloud Always Free

```bash
# Di VM (Ubuntu 22.04 ARM Ampere A1, Always Free):
sudo apt update && sudo apt install -y nodejs npm caddy
git clone https://github.com/Putra1996/Free-TV.git && cd Free-TV
npm ci --omit=dev            # hanya dependensi runtime

PUBLIC_ORIGIN=https://relay.domainanda.com PORT=8787 \
  nohup node deploy/relay-server.mjs > /var/log/tivora-relay.log 2>&1 &

# /etc/caddy/Caddyfile
# relay.domainanda.com {
#   reverse_proxy 127.0.0.1:8787
# }
sudo systemctl restart caddy
```

`PUBLIC_ORIGIN` **wajib** di belakang reverse proxy, karena relay memakai origin itu
untuk menulis ulang URL playlist agar bisa diakses TV.

Buka `https://relay.domainanda.com/?url=https://contoh.com/live.m3u8` — kalau muncul isi
playlist, relay siap. Lalu tempel URL itu (tanpa `?url=`) ke **Relay cadangan tambahan**.

## Resep: Netlify Function (darurat)

`api/relay.js` memakai `Request`/`Response` standar, jadi bisa dibungkus:

```js
// netlify/functions/relay.js
import handler from '../../api/relay.js';
export default async (req) => handler(req);
```

Lalu URL relay Anda `https://<situs>.netlify.app/.netlify/functions/relay`.

## Catatan keamanan

URL sumber yang lewat relay terlihat oleh operator relay. Untuk relay milik sendiri
(Oracle/VPS/Netlify), ini tidak masalah. Untuk gateway publik, hindari memutar channel
pribadi atau bertoken.
