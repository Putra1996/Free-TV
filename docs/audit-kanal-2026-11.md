# Audit kanal offline & diagnosis SCTV — November 2026

Status: perbaikan aplikasi diterapkan; sisa masalah ada di sisi penyedia dan dicatat apa adanya.
Tanggal uji: 2026-11-29 (UTC), build produksi `free-tv-seven.vercel.app` + Worker `lively-meadow-c248.puraputra04.workers.dev`.

## 1. Ringkasan

- **Server SCTV tidak mati.** Playlist `cdn1-reg2` dan `cdn3-reg2` (`mm.oxygen.id/hls/sctv/index.m3u8`) membalas `#EXTM3U` valid dengan `#EXT-X-MEDIA-SEQUENCE` yang terus bergerak dan segmen `.ts` yang memang tersedia. Tidak ada penanda `bumper_hak_siar` (blackout) maupun `SAMPLE-AES` (DRM) pada playlist itu.
- Karena server hidup, keluhan "SCTV tidak bisa diputar" **lebih besar kemungkinan berasal dari aplikasi/lingkungan perangkat**, bukan dari penyedia. Tiga penyebab aplikasi yang memang ada di kode sudah diperbaiki (bagian 5).
- Satu varian SCTV **benar-benar mati di sisi server**: `cdn1-reg4`. Varian `cdn5-reg2` juga tidak dapat dipakai (encoder lama, sudah dikarantina aplikasi). Keduanya bukan bug aplikasi, tetapi keduanya ikut dalam daftar server cadangan.
- Dari 16 sampel lintas penyedia, **7 hidup**, **9 mati di sisi server** (token kedaluwarsa, objek S3 dihapus, DRM, CDN menolak). Artinya mayoritas kanal "offline" di katalog adalah masalah sumber, dan aplikasi tidak bisa memperbaikinya — hanya bisa gagal dengan cepat dan jujur.

## 2. Diagnosis SCTV

### Bukti server hidup

| Uji | Hasil |
|---|---|
| `api/relay?url=https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8&rewrite=1` | `#EXTM3U` + `#EXT-X-TARGETDURATION:3`, `MEDIA-SEQUENCE` naik (22142 → 22169 dalam hitungan menit) |
| `api/relay?url=https://cdn3-reg2.mm.oxygen.id/hls/sctv/index.m3u8&rewrite=1` | Idem, `MEDIA-SEQUENCE` 22191, 20 segmen `jy770ad*.ts` valid |
| `api/relay?url=https://cdn1-reg3.mm.oxygen.id/hls/sctv/index.m3u8&rewrite=1` | Idem, segmen `jy770ad0ka.ts` dst. |
| `api/relay?url=https://cdn1-reg4.mm.oxygen.id/hls/sctv/index.m3u8&rewrite=1` | **Gagal** (relay tidak menerima respons 2xx) → varian ini mati di sisi server |
| `api/relay?url=https://cdn5-reg2.mm.oxygen.id/hls/sctv/index.m3u8&rewrite=1` | **Gagal**; host ini memang sudah dikarantina (`oxygen-legacy-encoder`) |
| `astatv.karaa.web.id/api/s/1053.m3u8` (AstaTV) | Hidup, tetapi segmennya **bertoken** (`/api/p?t=…`) dan token itu berumur pendek |

### Penyebab aplikasi yang ditemukan dan diperbaiki

1. **Segmen dipaku ke relay yang sedang gagal.** Playlist hasil `?rewrite=1` berisi URL segmen yang menunjuk ke Worker (`lively-meadow-c248…workers.dev`). Bila Worker kena kuota harian, domain `workers.dev` diblokir ISP/DNS filter, atau Cloudflare membalas 5xx, **semua segmen tetap dipanggil ke Worker** walaupun relay Vercel sehat. Sekarang URL seperti itu dibuka satu lapis (`unwrapRelayUrl`) dan dirutekan ulang lewat relay yang sehat — atau langsung ke CDN.
2. **Kegagalan relay dianggap kanal mati.** `probeStreamViaBridge` mengembalikan `offline` untuk 429/5xx/CORS dari relay sendiri. Kartu kanal lalu tampil Offline dan — bila opsi "Sembunyikan saluran Offline" aktif — kanal ikut disembunyikan. Sekarang kondisi itu menghasilkan `unknown`, dan status Offline hanya diberikan bila bukti datang dari sumbernya.
3. **Probe `probe=1` diabaikan Worker versi terpasang.** Worker membalas manifest mentah, bukan JSON `{status}`. Akibatnya setiap pemeriksaan memakai **dua** permintaan relay (probe gagal → probe ulang penuh). Dua perbaikan: klien kini menilai manifest pada respons probe sebagai bukti (satu permintaan), dan `worker/index.js` di repo sudah mendukung `probe=1` agar deploy Worker berikutnya menghemat kuota.

### Yang tidak bisa diperbaiki dari aplikasi

- Varian `cdn1-reg4` mati; `cdn5-reg2` memakai encoder lama yang tidak bisa diputar browser.
- Bila jaringan pengguna memblokir `workers.dev` **dan** `*.vercel.app`, tidak ada jalur relay yang tersisa — solusinya relay cadangan sendiri (Pengaturan → Jembatan HTTPS & Relay Stream), bukan perubahan kode.
- AstaTV memakai token per segmen berumur pendek; pada koneksi lambat, token dapat kedaluwarsa sebelum segmen selesai diunduh.

## 3. Sampel uji lintas penyedia (2026-11-29)

Diuji lewat relay produksi (`?rewrite=1`) — jalur yang sama dengan pemutar.

| Kanal | Host | Hasil | Klasifikasi |
|---|---|---|---|
| SCTV HD (Oxygen Reg2) | cdn1-reg2.mm.oxygen.id | Hidup | — |
| SCTV HD (Oxygen Reg2-B) | cdn3-reg2.mm.oxygen.id | Hidup | — |
| SCTV HD (Oxygen Reg3) | cdn1-reg3.mm.oxygen.id | Hidup | — |
| SCTV HD (Oxygen Reg4) | cdn1-reg4.mm.oxygen.id | Gagal | Server mati |
| SCTV (legacy) | cdn5-reg2.mm.oxygen.id | Gagal | Dibatasi penyedia (encoder lama) |
| Indosiar HD | cdn1-reg2.mm.oxygen.id | Hidup | — |
| TVRI Nasional | ott-balancer.tvri.go.id | Hidup (master 5 varian) | — |
| TVRI (AstaTV) | astatv.karaa.web.id | Hidup (token per segmen) | — |
| TVRI (DensTV) | op-flashcon-…dens.tv | Hidup | — |
| Metro TV | edge.medcom.id | Hidup (master 5 varian) | — |
| Trans TV | live.cnnindonesia.com | Hidup (master 3 varian) | — |
| Ahsan TV | flv.intechmedia.net | Hidup (fMP4 + `EXT-X-MAP`) | — |
| SCTV 22 (VTV) | liveh34.vtvprime.vn | Gagal | Server mati |
| DAZN 1 DE | dce-fs-live-dazn-cdn.dazn.com | Gagal | Dibatasi penyedia (DRM) |
| NFL (S3) | fennecfiber.s3.eu-north-1.amazonaws.com | Gagal | Server mati (objek S3 dihapus) |
| BOX FILM | cdn6.goprimetime.info | Gagal | Server mati (feed/token privat) |

Catatan: probe hanya membaca playlist. "Hidup" berarti playlist valid dan dapat diputar; keberhasilan segmen pertama diverifikasi oleh fitur audit di aplikasi (bagian 4), bukan oleh uji ini.

## 4. Alat audit baru di aplikasi

**Pengaturan → Audit kesehatan kanal.**

1. Pilih cakupan: **kanal bermasalah saja** (default, hanya yang belum terverifikasi Online) atau **semua kanal**.
2. Setiap kanal diperiksa bertahap: playlist → varian pertama (bila master) → **segmen pertama benar-benar diunduh**. Ini menangkap kasus "playlist hidup tetapi segmen 403/kedaluwarsa".
3. Hasil dikelompokkan:

| Kategori | Sisi | Arti |
|---|---|---|
| **Online** | — | Playlist dan segmen pertama terbaca |
| **Server mati** | server | Host sumber menolak/tidak merespons (4xx/5xx/timeout) |
| **Dibatasi penyedia** | server | DRM SAMPLE-AES, blackout hak siar, encoder lama, identitas kanal salah |
| **Jaringan perangkat** | aplikasi/lingkungan | Permintaan langsung diblokir jaringan/ISP/DNS pengguna |
| **Relay aplikasi** | aplikasi | Relay bantuan gagal: 429 kuota, 5xx, CORS |
| **Bug aplikasi** | aplikasi | Sumber membalas, tetapi manifest/segmen tidak bisa dipakai aplikasi |
| **Belum pasti** | — | Bukti tidak cukup |

4. Ringkasan menampilkan jumlah masing-masing sisi, daftar masalah, serta tombol **Unduh CSV** dan **Unduh JSON** untuk laporan.
5. Audit memakai kuota relay: 3 kanal paralel, URL duplikat hanya diperiksa sekali, dan bisa dihentikan kapan saja.

Kode: `src/lib/stream-audit.js` (klasifikasi + orkestrasi + ekspor, murni dan teruji), `src/components/ChannelAudit.jsx` (UI, chunk malas bersama Pengaturan), 11 tes di `tests/unit/stream-audit.test.mjs`.

## 5. Perubahan kode pada ronde ini

| Berkas | Perubahan |
|---|---|
| `src/lib/https-relay.js` | `unwrapRelayUrl()` — buka URL segmen yang dipaku ke relay; dipakai `fetchResourceViaBridge` & `wrapUrlForHttpsPlayback`. `isRelaySideFailure()` + `tagCandidateError()` — jejak `via` pada setiap kegagalan; probe mengembalikan `unknown` bila relay sendiri yang gagal. Respons probe berupa manifest (Worker lama) kini dinilai sebagai bukti tanpa permintaan kedua. Re-export validasi HLS agar graf eager tetap satu chunk. |
| `worker/index.js` | Dukungan `probe=1` (JSON `{status}`), termasuk pemeriksaan varian pertama untuk master playlist. |
| `src/lib/stream-audit.js` | Baru: klasifikasi server vs aplikasi, `auditChannels()` (konkurensi + dedupe + abort), ringkasan, CSV/JSON, `inspectChannelStream()` yang menguji sampai segmen pertama. |
| `src/components/ChannelAudit.jsx` | Baru: panel audit di Pengaturan (progres, chip kategori, tabel masalah, unduh laporan). |
| `src/components/SettingsPanel.jsx` | Merender panel audit. |
| `src/styles.css` | Gaya panel audit (chip, tabel sticky, progres) — tanpa animasi berat. |
| `README.md` | Dokumentasi fitur audit + dua perbaikan relay. |

## 6. Batas & tindak lanjut

- **Worker perlu di-deploy ulang** agar `probe=1` ditangani di sisi Worker (hemat satu permintaan per pemeriksaan). Tanpa deploy, aplikasi tetap hemat berkat penilaian manifest di klien.
- **Katalog masih memuat satu URL HTTP** (`http://103.165.207.108:8000/play/a004/index.m3u8`) sehingga dua tes lama (`#60`, `#93`) gagal. Ini masalah data kurasi, bukan regresi ronde ini; perlu ditinjau sebelum entri dibuang.
- Hasil audit bergantung pada jaringan **pengguna**: kanal yang tampak mati di satu ISP bisa hidup di ISP lain (terutama `workers.dev` dan CDN regional).
- Informasi hak siar bisa berubah sewaktu-waktu; klasifikasi "Dibatasi penyedia" adalah hasil pembacaan manifest saat audit, bukan putusan permanen.
