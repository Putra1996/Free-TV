# Perawatan berkala — Desember 2026

Putaran ini memeriksa kondisi aplikasi lalu memperbaiki tiga hal yang membuat
kanal terasa "tidak lancar" walau sumbernya sehat. Tidak ada perubahan katalog
dan tidak ada fitur yang dihapus.

## 1. Hasil pemeriksaan (sebelum perubahan)

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| Integritas katalog | `npm run audit:catalog` | 5.058 entri, 2.634 URL unik, **0 konflik**, 92 sidik jari dikarantina |
| Kelayakan putar (ketat) | `npm run audit:playability` | **0 temuan yang memblokir pemutaran** |
| Anggaran DOM | `npm run audit:dom` | kartu dasar 14 elemen, varian terberat 21, shell 465 → **OK** |
| Skema URL katalog | pemeriksaan baru di `tests/unit/maintenance.test.mjs` | 0 entri HTTP, 0 host diblokir build statis, semua URL utuh |
| Host terpusat | `npm run audit:playability` | `ott-balancer.tvri.go.id` 362, `astatv.karaa.web.id` 314, `cdn1-reg2.mm.oxygen.id` 211 (titik gagal tunggal, dicatat) |
| Anggaran bundel | `npm test` | eager 144,10 KB gzip (< 145), chunk Player 82.498 B (< 82 KB), mesin media tetap terpisah |

Katalog bersih, jadi perbaikan diarahkan ke **siklus hidup pemutaran**.

## 2. Yang diperbaiki

### a. Tanda "relay menolak host" kedaluwarsa setelah 5 menit
`relayHostBad` sebelumnya menyimpan penolakan relay per host **sepanjang sesi**.
Satu 403/5xx sesaat membuat channel terus memakai relay peringkat kedua sampai
halaman dimuat ulang. Sekarang penanda punya masa berlaku
(`RELAY_HOST_BAD_TTL_MS = 5 menit`) dan dibersihkan otomatis; keberhasilan relay
tetap menghapus penanda lebih cepat. Lokasi: `src/lib/https-relay.js`
(`isHostRelayMarkedBad`, `markHostRelayFailure`, `orderedGateways`).

### b. Kembali dari latar belakang tidak lagi dianggap "tersendat"
Setelah aplikasi disembunyikan (pindah aplikasi, layar mati), `lastProgress`
menjadi basi. Tick pertama saat kembali membuat pengawas mengira siaran macet,
melempar status *recovering*, dan memakan jatah pemulihan 3 kali/60 detik —
ujungnya pesan "Siaran terus tersendat" padahal gambar baik. Sekarang
`visibilitychange` mengatur ulang jam pengawas tanpa mengubah status.
Lokasi: `src/lib/playback-engine.js` (`visibilityHandler`).

### c. Halaman yang dipulihkan dari bfcache mendapat mesin pemutar baru
`pagehide` mematikan mesin pemutar. Bila browser memulihkan halaman dari cache
belakang (bfcache), mesin lama tetap mati sehingga tombol putar diam saja tanpa
penjelasan. Sekarang `pageshow` dengan `event.persisted` menaikkan `engineEpoch`
sehingga mesin dibuat ulang dan kanal dipilih kembali.
Lokasi: `src/components/Player.jsx`.

### d. Mode ringan memeriksa lebih sedikit sumber
Perangkat TV/kelas bawah (mode `lite`) kini memakai `probeLimit` 10 dan
`bootDelay` 1,8 detik (ponsel biasa tetap 14/1,2 dtk, desktop 28/0,85 dtk) supaya
layar pertama dan zapping tidak berebut jaringan dengan probe status.
Lokasi: `src/App.jsx`.

## 3. Cara mengulang perawatan

```bash
npm install
npm run maintenance   # audit katalog + kelayakan putar + anggaran DOM
npm run build         # cek ulang anggaran bundel
npm test              # 389 tes (satu tes butuh internet ke putra1996.github.io)
```

Tes penjaga baru:

- `tests/unit/relay-host-ttl.test.mjs` — penanda relay turun peringkat lalu pulih
  setelah masa berlaku, per host dan per relay.
- `tests/unit/maintenance.test.mjs` — kebersihan katalog + pemulihan sesi
  (bfcache, latar belakang, mode ringan) + ketersediaan `npm run maintenance`.
- `tests/unit/playback-engine.test.mjs` — "kembali dari latar belakang tidak
  memicu pemulihan palsu" (gagal bila `visibilityHandler` dilepas).

## 4. Batas yang tetap diakui

- Pemindaian 5.058 kanal sungguhan hanya bisa dilakukan dari jaringan pengguna
  (sandbox pengembangan tanpa akses jaringan umum); audit di sini bersifat
  struktural dan lewat `/api/relay`, `/api/diag`, `/api/health`.
- SCTV lewat Worker ke Oxygen masih ±2 detik per permintaan manifest; sisa jeda
  didominasi unduhan fragmen ±940 KB.
- Kanal yang benar-benar mati tetap berakhir di pesan error yang jelas, bukan
  dipaksa "seolah jalan".

## 5. Lanjutan: edge Oxygen tercepat untuk SCTV/Indosiar

Pengukuran `/api/diag` (Vercel → Worker → CDN) untuk manifest SCTV yang sama:

| Edge | Waktu respons |
|---|---:|
| `cdn1-reg3.mm.oxygen.id` | 2.155 ms |
| `cdn1-reg2.mm.oxygen.id` | 2.545 ms |
| `cdn1-reg4.mm.oxygen.id` | 3.499 ms |

Selisih edge tercepat dan terlambat mencapai ±1,3 detik untuk permintaan yang
sama. Katalog juga memuat kanal ini dari ketiga edge (`cdn1-reg2/3/4`), jadi
pemilihan manual selalu bergantung tebakan pengguna.

**Perbaikan.** `src/lib/oxygen-hosts.js` (chunk malas 1,7 KB) membalap ketiga
edge lewat relay, memakai edge pertama yang mengembalikan playlist `#EXTM3U`
yang sah, lalu membatalkan sisanya. Aturannya:

- URL asli **ikut berlomba**, jadi jalur ini tidak pernah lebih lambat daripada
  permintaan biasa — pemenangnya paling lambat sama dengan URL asli.
- `cdn2-reg2` tidak pernah dipakai (host itu menjawab 403) dan port non-443
  dilewati.
- Pemenang diingat 30 menit per path, sehingga putar ulang tidak memeriksa ulang.
- Waktu habis (2,5 detik), gagal semua, isi non-playlist, `AbortController`
  pemutar, atau browser tanpa `Promise.any` → kembali ke URL asli tanpa error.
- Balapan juga dimulai saat kartu channel disentuh (`playback-warm.js`), jadi
  hasilnya sudah siap ketika tombol putar ditekan.
- Mesin hanya menyentuh modul ini untuk sumber **langsung** Oxygen
  (`source.direct` + `oxygen.id`); sumber konversi `/api/stream` tidak diubah.

Tes: `tests/unit/oxygen-hosts.test.mjs` (6 tes) — edge tercepat menang dan yang
kalah dibatalkan, cache, cdn2-reg2 dikecualikan, semua jalur gagal kembali ke URL
asli, dan hook pemutar/`playback-warm` terpasang.
