# Playlist MonyetPro (baru.pw) — status & batasan

## Yang ditambahkan

Sembilan entri satu-ketuk di *Tambah playlist → Dari URL*, semuanya dimuat
**malas** lewat `src/lib/extra-sources.js` (di-`import()` saat dialog dibuka,
chunk terpisah 268 B) sehingga chunk eager tidak bertambah. Dua entri lama
(Live Event TVStream, 1TV ETV Lite) ikut dipindah ke berkas itu supaya eager
justru menyusut: 147.419 B → **147.357 B gzip**.

| Nama | URL |
| --- | --- |
| Live Event TVStream | `https://free-tv-seven.vercel.app/api/tvstream` |
| 1TV ETV Lite | `https://free-tv-seven.vercel.app/api/mcmc` |
| Vision+ (MonyetPro) | `https://baru.pw/uwek.php` |
| Unifi TV (MonyetPro) | `https://baru.pw/unikk.php` |
| StarHub (MonyetPro) | `https://baru.pw/ngehub.php` |
| Live Event Stan | `https://baru.pw/stuni.php` |
| Live Event StarHub | `https://baru.pw/oger.php` |
| Live Event RBTV | `https://baru.pw/rbe.php` |
| Live Event Vision+ | `https://baru.pw/ogeir.php` |

## Hasil audit akses (11 Des 2026)

| Jalur uji | Hasil |
| --- | --- |
| `https://baru.pw/` (halaman depan) | **200** — "BEWW · FREE PLAYLIST OTT NAVIGATOR", distribusi lewat Bot Telegram/WhatsApp |
| `baru.pw/*.php` dari relay Worker | gagal (di sisi server sumber) |
| `baru.pw/uwek.php` lewat `r.jina.ai` | **403 Forbidden** |
| `baru.pw/uwek.php` lewat `/api/relay` aplikasi | gagal |

Artinya: endpoint `.php` itu memblokir **semua** pengambil non-browser. Dari
browser pengguna sendiri kadang lolos karena membawa UA + Referer asli.

## Perilaku di aplikasi

- Entri hanya **mengisi kolom URL**; tidak ada pengambilan otomatis di latar
  belakang dan tidak ada header palsu yang dikirim.
- Kalau impor gagal (403/blocked), dialog menampilkan pesan jujur
  "Sumber playlist sedang tidak merespons atau membatasi akses…". Itu **bukan**
  bug aplikasi.
- Tidak ada endpoint baru, tidak ada proxy khusus, tidak ada upaya menembus
  proteksi hotlink situs sumber.

## Batasan jujur

- Ketujuh sumber berasal dari aplikasi pihak ketiga yang mendistribusikan ulang
  kanal berlangganan (Vision+, Unifi TV, StarHub) secara gratis; pemutaran bisa
  gagal kapan saja dan bukan kewajiban aplikasi untuk menjaminnya.
- Pemutaran nyata tidak bisa diuji dari sandbox (tidak ada browser). Yang sudah
  diuji: format entri, URL https tanpa kredensial, dan pemisahan chunk.
