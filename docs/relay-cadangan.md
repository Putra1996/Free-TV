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
Isi satu URL https per baris (maksimal 8).

### Kumpulan relay (bukan sekadar cadangan)

Sejak 19 Des 2026 relay utama dan relay tambahan disusun sebagai **lingkaran**
lalu diputar menurut seed sesi: setiap pemuatan halaman mulai dari relay yang
berbeda dan tetap memakai relay itu selama sesi (sticky). Akibatnya:

- kuota beberapa Worker berbeda **terpakai bersamaan**, tidak menumpuk di Worker pertama;
- satu penonton tidak berpindah relay di tengah siaran, jadi tidak ada patah gambar;
- relay yang membalas **HTTP 429 (Error 1015, kuota habis)** atau 5xx otomatis
  dijeda 5 menit dan dilewati; penonton pindah ke relay berikutnya tanpa error.

**Pengaturan** menampilkan panel *Status relay*: berapa relay terpasang, mana yang
sedang dijeda dan sisa detiknya, serta tombol **Periksa relay** yang hanya mengirim
satu `?ping=1` per relay (bukan probe kanal, jadi tidak memakan kuota segmen).

Urutan percobaan:

1. relay kustom (bila diisi — selalu didahulukan, tidak ikut dirotasi),
2. lingkaran relay: Worker utama + relay tambahan (diputar per sesi),
3. relay Vercel bawaan,
4. gateway publik (allorigins, dsb.) sebagai jalan terakhir.

### Afinitas relay per host (19 Des 2026)

Rotasi bisa salah sasaran: relay yang bagus untuk kanal biasa belum tentu bisa
menyuntikkan header Oxygen (SCTV, Indosiar, JTV). Karena itu relay diurutkan
**per host**:

- relay yang sudah berhasil untuk sebuah host dipakai lagi untuk host itu;
- relay yang menolak (401/402/403/404 atau halaman non-media) dicatat gagal
  **hanya untuk host tersebut** — host lain tidak terpengaruh;
- untuk host ber-header khusus, Worker utama tetap dicoba lebih dulu sampai ada
  relay lain yang benar-benar berhasil. Satu relay salah = siaran mati, jadi
  keandalan didahulukan di atas pemerataan beban untuk kanal seperti SCTV.

### Membedakan "penyedia menolak 403" dari "Cloudflare memblokir relay"

Pesan aplikasi *"Penyedia menolak (403)"* bisa berasal dari dua pihak berbeda, dan
tindakannya tidak sama:

| Gejala | Penyebab | Tindakan |
| --- | --- | --- |
| `403` berbadan HTML kecil (mis. *Attention Required / error code: 1010*) | **Cloudflare** memblokir permintaan relay | relay dijeda otomatis, permintaan pindah ke relay lain |
| `403` dari CDN tanpa penanda Cloudflare | CDN menolak relay/IP tersebut | relay dicatat gagal **hanya untuk host itu**, relay lain tetap dipakai |

Karena CDN juga bisa membalas HTML, relay hanya dijeda bila badan respons memuat
penanda khas Cloudflare (`cloudflare`, `error code: 10xx`, `attention required`).
Untuk permintaan biner (segmen), relay tidak dijeda global — cukup dicatat gagal
untuk host itu supaya pemutaran tidak ikut mati di kanal lain.

`public/cek-sctv.html` membaca daftar relay dari `localStorage` (utama + tambahan),
menguji masing-masing (ping → manifest → segmen), lalu menyimpulkan: **SEHAT**,
**BUTUH RELAY KEDUA**, atau **SEMUA GAGAL**. Halaman ini yang dipakai untuk memastikan
sisi mana yang menolak sebelum mengubah apa pun.

### Menambah Worker di akun Cloudflare lain

1. Buka Cloudflare → Workers & Pages → **Create Worker**, tempel isi `worker/index.js`
   (tanpa `import`), deploy.
2. Catat URL `https://<nama>.<akun>.workers.dev`, uji `?ping=1` → harus
   `{"ok":true,"relay":"tivora-workers"}`.
3. Tempel URL itu di **Relay cadangan tambahan**, satu per baris, lalu **Simpan**.
4. Buka **Periksa relay** — semua harus berstatus OK.

Catatan jujur: membuat beberapa akun gratis hanya untuk mengalikan kuota
100.000/hari **melanggar Ketentuan Layanan Cloudflare** dan akun bisa ditangguhkan.
Kuota dihitung per akun, dan satu akun berbayar (Workers Paid, 10 juta/bulan)
jauh lebih kuat — serta tidak berisiko — daripada tiga akun gratis.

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
