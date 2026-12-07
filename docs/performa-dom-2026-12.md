# Performa: membaca trace Lighthouse & anggaran DOM kartu

_Catatan Desember 2026. Trace yang diperiksa: Lighthouse Performance di
`putra1996.github.io` — LCP **0,86 s**, TBT **0,00 ms**, jendela tugas
752–847 ms dengan **Rendering 85 ms, Scripting 6 ms, Painting 3 ms**._

## 1. Apa arti angka itu

- **LCP 0,86 s** — elemen terbesar sudah tampil di bawah satu detik. Tidak ada
  yang perlu dikejar di jalur kritis.
- **TBT 0,00 ms** — tidak ada tugas panjang di main thread. Bundle JS, hidrasi,
  dan pemuatan katalog **bukan** masalah.
- **Rendering 85 ms dari ~95 ms** — biaya terbesar memang *render* (style,
  layout, paint). Ini yang membuat saran **“Optimize DOM size”** masuk akal:
  bukan lambat, tapi jumlah elemen per kartu membuat pekerjaan render dan memori
  lebih besar dari yang perlu.

Kesimpulan: aplikasi sudah cepat. Yang bisa diperbaiki adalah **efisiensi
markup**, bukan kecepatan JS.

## 2. Angka sebelum dan sesudah

Diukur dengan `npm run audit:dom` (render nyata komponen lewat Vite +
`react-dom/server`, lalu hitung elemen):

| Bagian | Sebelum | Sesudah | Selisih |
| --- | --- | --- | --- |
| Kartu dasar (kanal TV biasa) | 24 elemen / 1.888 B | **14 elemen / 944 B** | −42% elemen, −50% HTML |
| Kartu Live Event | 18 elemen / 1.627 B | **13 elemen / 866 B** | −28% |
| Kartu offline (+ tombol Cek) | 31 elemen | **21 elemen** | −32% |
| Kartu dengan pratinjau jadwal | 32 elemen | **22 elemen** | −31% |
| Shell aplikasi (tanpa kartu) | 542 elemen | 542 elemen | — |
| **Perkiraan halaman awal, 36 kartu** | **≈1.406 elemen** | **≈1.046 elemen** | **−26%** |

DevTools menandai DOM besar mulai ±800 elemen dan memberi peringatan lebih
keras di ±1.400. Halaman kini berada di bawah ambang peringatan berat itu.

## 3. Yang diubah

1. **Badge status tidak lagi dua kali di DOM.** Dulu tiap kartu punya badge di
   area logo (`span > i + span` = 3 elemen) *dan* badge kecil di baris meta
   (3 elemen) — padahal CSS hanya menampilkan salah satunya tergantung tampilan
   grid/list. Sekarang:
   - tampilan **grid**: pil status digambar sebagai `::after` pada `.channel-art`
     (`content: 'Online' | 'Offline' | 'Cek…'`), **nol elemen**;
   - tampilan **list**: tetap satu badge DOM (`span` + teks) dengan titik status
     dari `::before`, sehingga teks status tetap terbaca pembaca layar.
2. **Tombol putar saat hover jadi pseudo-element.** Dulu `span > svg > path`
   (3 elemen) untuk setiap kartu, selalu ada di DOM meski transparan. Sekarang
   `.channel-art::before` dengan latar lingkaran + ikon play (data URI). Varian
   “offline” tetap punya warna merah dan ikon terang.
3. **Hati favorit digambar dengan CSS mask.** Dulu `svg + path` (2 elemen) per
   kartu. Sekarang `.channel-favorite::before` dengan `mask-image` outline dan
   varian `selected` yang terisi; warna tetap mengikuti `currentColor` sehingga
   mode terang/gelap tidak berubah.
4. **Status untuk pembaca layar dipindah ke `title` artikel.** Badge tetap punya
   `aria-label` di tampilan list; di grid, status tersedia lewat atribut
   `data-health` + `title` kartu. Nama tombol “Tonton &lt;kanal&gt;” **tidak**
   diubah supaya uji e2e dan kebiasaan pengguna tetap sama.

## 4. Cara menjaga supaya tidak kembali membengkak

- `npm run audit:dom` — mencetak jumlah elemen per varian kartu dan shell.
  Anggaran: kartu dasar ≤ 15, varian terberat ≤ 23, shell ≤ 560.
- `tests/unit/dom-budget.test.mjs` — menjalankan skrip di atas dan menolak
  regresi, termasuk kembali memakainya `span`/`svg` untuk hover play, titik
  status, atau hati favorit.

## 5. Saran lain di panel Lighthouse (dan apa yang realistis)

| Saran | Status | Alasan |
| --- | --- | --- |
| **Optimize DOM size** | dikerjakan | −26% elemen halaman awal; lihat §2 |
| **Use efficient cache lifetimes** | batas platform | Header cache di **GitHub Pages** tidak bisa diatur proyek (aset ber-hash memakai masa cache pendek bawaan Pages). Di Vercel, aset ber-hash disajikan dengan cache panjang oleh platform. Ini bukan bug aplikasi dan tidak bisa “diperbaiki” dari kode selama halaman diukur di Pages. |
| **3rd parties** | tidak ada | Font, ikon, dan pemutar di-bundle sendiri; tidak ada skrip pihak ketiga yang dimuat saat halaman awal. |
| **Render-blocking requests** | wajar | Satu bundel CSS (±29 KB gzip) + modul JS. Memecah lebih jauh akan menambah round-trip. |
| **Network dependency tree** | wajar | HTML → JS → katalog JSON. Katalog JSON inilah yang memangkas waktu parse M3U (lihat README). |

## 6. Kalau masih ingin DOM lebih kecil

Dua langkah berikutnya, berurutan dari yang paling berdampak:

1. **Windowing grid**: hanya render kartu di sekitar viewport. Ini membuat DOM
   tetap ±40 kartu walau pengguna menggulir ribuan kanal. Perlu penanganan
   khusus untuk navigasi panah dan tinggi kartu, jadi lebih berisiko daripada
   perubahan ronde ini.
2. **Ikon chrome jadi mask CSS**: 57 `<svg>` + 155 `<path>` di shell (nav,
   tile menu, tab kategori). Bisa dipangkas ±200 elemen, tapi menyentuh tampilan
   di banyak tempat sekaligus.
