from pathlib import Path
from html import escape
import json, hashlib

root = Path(__file__).resolve().parents[1]
audit = root / 'audit'
validation = json.loads((audit / 'validation-summary.json').read_text())
if not validation.get('allPassed'):
    raise SystemExit('Do not publish a passing report: final validation has not passed.')
before = json.loads((audit / 'baseline-fair.json').read_text())
after = json.loads((audit / 'after-fair.json').read_text())
live = json.loads((audit / 'adaptive-production.json').read_text())
unit_count = next(t['testCount'] for t in validation['tasks'] if t['id'] == 'unit')
browser_count = next(t['testCount'] for t in validation['tasks'] if t['id'] == 'browser')

def ref(file, marker):
    lines = (root / file).read_text().splitlines()
    line = next((i + 1 for i, value in enumerate(lines) if marker in value), 1)
    return f'{file}:{line}'

def seconds(value):
    return f'{value / 1000:.2f}'.replace('.', ',')

findings = [
    ('P1', 'Kualitas belum bisa dipilih per channel', 'Preferensi global + pengecualian per channel, penyimpanan lokal, dan aksi eksplisit menerapkan ke semua. Nilai v1 dimigrasikan.', ref('lib/streaming.mjs', 'effectiveQuality')),
    ('P1', 'Pergantian kualitas mengosongkan buffer', 'Setter currentLevel yang destruktif diganti nextLoadLevel. Uji browser membuktikan media source tidak dibuat ulang pada pergantian kualitas HLS native.', ref('src/lib/playback-engine.js', 'export function applyHlsQuality')),
    ('P1', 'Semua konversi video terkunci 720p', 'Target konversi mengikuti preferensi dan kemampuan server. Default sampai 1080p; 4K native tidak dipotong. Tidak mengiklankan resolusi yang tidak tersedia.', ref('lib/streaming.mjs', 'conversionHeight')),
    ('P1', 'Respons dan decoder lama mengganggu zapping', 'Generation guard, pembatalan request, debounce 180 ms, dan penghentian loader lama. Uji 50 pilihan cepat hanya membuka pilihan terakhir.', ref('src/lib/playback-engine.js', 'switch(channel')),
    ('P1', 'Sesi tujuan hangat terhapus sebelum diambil', 'Handover transaksional: ambil sesi tujuan dahulu, baru lepaskan lease sebelumnya. Regresi A→B→A diuji; reuse terkonfirmasi pada sumber asli.', ref('src/lib/playback-engine.js', 'Keep the previous lease')),
    ('P1', 'Pembatasan proses dapat dilampaui saat startup/stop', 'Reservasi dihitung sebelum pekerjaan async; slot dilepas setelah proses benar-benar selesai. Owner, request ID, dan generasi dipisahkan.', ref('lib/session-pool.mjs', 'async acquire')),
    ('P1', 'Encoder standby bersaing dengan Full HD', 'Admission komputasi berbobot; standby dilepas lebih dahulu. Pada budget 2, satu FHD tidak bersaing dengan encoder standby. Ini model admission, bukan quota CPU OS.', ref('lib/session-pool.mjs', 'const cost = conversionCost')),
    ('P1', 'Codec gagal dicoba kembali pada setiap kunjungan', 'Profil yang berhasil diputar diingat 24 jam. Cache tidak diisi hanya karena request berhasil atau manifest terbaca.', ref('src/lib/playback-client.js', 'rememberCodec')),
    ('P2', 'Spinner/recovery tidak selalu mencerminkan video', 'Watchdog dan retry dibatasi; progres waktu media menghapus overlay recovery yang tertahan jika browser tidak mengirim playing lagi.', ref('src/lib/playback-engine.js', 'pipeline.lastTime = video.currentTime')),
    ('P2', 'Status sumber 403/404 disamakan dengan gangguan umum', 'Status penting diteruskan. Akses ditolak/sumber hilang tidak memicu percobaan konversi berulang untuk melewati pembatasan.', ref('server.js', 'const status = [401')),
    ('P2', 'Buffer dan perubahan preferensi terlalu kasar', 'Profil Cepat/Seimbang/Stabil, batas durasi yang benar, target payload sekitar 32 MiB, back-buffer 5 detik, dan bitrate fragmen terukur.', ref('lib/streaming.mjs', 'bufferConfig')),
    ('P2', 'Tidak ada adaptasi terhadap tekanan pemutaran', 'Pengamatan frame dan waktu media; batas sementara tidak mengubah pilihan tersimpan. Mode tetap tidak diturunkan otomatis. Compositor yang menjatuhkan frame tanpa keterlambatan waktu tidak cukup untuk berulang kali menurunkan konversi.', ref('src/lib/playback-engine.js', 'adaptPerformance')),
    ('P2', 'Volume/mute berubah saat berganti channel', 'Inisialisasi audio hanya sekali per pemutar, lalu mempertahankan pengaturan pengguna.', ref('src/lib/playback-engine.js', 'didInitializeAudio')),
    ('P2', 'Playlist diparsing ulang saat render', 'Inisialisasi localStorage dibuat lazy; data rusak dinormalisasi. Sidebar pemutar dimemoisasi dan diberi pemuatan bertahap.', ref('src/lib/library.js', 'lazy initializer')),
    ('P2', 'Peringatan input controlled/uncontrolled pada impor', 'Pemisahan identitas elemen URL dan file. Tab-file regression test memeriksa tidak ada warning React.', ref('src/components/ImportDialog.jsx', 'key="url-entry"')),
    ('P2', 'Koneksi, URL media, dan diagnostik perlu batas jelas', 'DNS publik dipin, keep-alive dibatasi, semua logo melewati proxy, token diverifikasi sebelum FFmpeg, serta ekspor diagnostik menyisihkan URL/token/owner ID.', ref('lib/upstream.mjs', 'publicAddresses')),
    ('P2', 'Router media berbeda antara dev dan produksi', 'Satu router Express untuk kedua mode, ditambah graceful shutdown dan uji build produksi.', ref('server.js', 'createApplication')),
]

benchmark_rows = []
for index, (old, new) in enumerate(zip(before['samples'], after['samples'])):
    name = 'Kembali ke Nat Geo HD' if index == 2 else f"{old['name']} · pertama"
    benchmark_rows.append((name, seconds(old['firstFrameMs']), seconds(new['firstFrameMs']), seconds(old['stableReadyMs']), seconds(new['stableReadyMs']), 'Ya' if new['acquisitions'][-1]['reused'] else 'Tidak'))

limits = [
    'Tidak ada jaminan semua channel bebas buffering. Provider, keyframe, jaringan, codec, perangkat, dan kapasitas server tetap menentukan.',
    'Konversi/render Full HD masih menunjukkan frame drop dan buffering di lab bersama 2 CPU/3931 MiB. Jangan menyatakan FHD atau 4K konversi telah lolos sertifikasi realtime berkelanjutan.',
    'Uji 4K adalah fixture sintetis 3840×2160, 10 fps. Ini menguji resolusi dan pemilihan varian, bukan throughput 4K siaran asli atau bukti playlist contoh menyediakan 4K.',
    'Cache siap pakai hanya sampai 18 detik dan bersifat best effort. Tekanan budget, perubahan kualitas, expiry, atau proses sumber yang berhenti dapat membuat cache dilepas.',
    'Cold start tetap variatif. Pada uji diagnostik lain, startup sempat melebihi 20 detik. Angka tabel bukan SLA atau rata-rata statistik.',
    'Kualitas konversi dapat turun sementara dalam mode adaptif. Pilihan tersimpan tidak berubah; tombol coba kualitas pilihan dan mode tetap tersedia.',
    'Batas konversi default 1080p, juga mengikuti budget komputasi. Naikkan batas hanya pada hardware yang sanggup. GPU encoding, tone mapping HDR, dan uji 4K konversi berkelanjutan belum disertakan.',
    'Belum diuji 24 jam, beban banyak pengguna, perangkat Android TV/iOS fisik, Safari, atau Firefox. Tidak semua 178 channel diperiksa kesehatan siarannya.',
    'Owner/lease bukan autentikasi akun. Deployment publik tetap membutuhkan login, TLS, kuota, isolasi FFmpeg/cgroup, dan monitoring.',
    'Build berhasil, dengan peringatan chunk media >500 kB. Pemutar dimuat lazy; peringatan ini belum dieliminasi.',
]

f = live.get('final', {})
cleanup = live.get('cleanup', {})
diagnostics = live.get('diagnostics', {})
metrics = diagnostics.get('metrics', {})
last_clock = f.get('mediaSecondsAdvanced', 0)
last_wall = f.get('sameSourceTailMs', 0) / 1000
last_frames = f.get('totalFrames', 0)
last_dropped = f.get('droppedFrames', 0)
rendered_fps = (last_frames - last_dropped) / last_wall if last_wall else 0
quality_chain = ' → '.join(f"{item.get('maxHeight')}p" for item in live.get('acquisitions', []) if item.get('status') == 200)

md = f'''# Audit streaming — Tivora 2.0

Status: fitur dan perbaikan diterapkan; batas performa perangkat/sumber tetap dicatat.
Validasi akhir: {validation['finishedAt']}.

## Ringkasan hasil

- Kualitas global dan per channel: Auto, 480p, 720p, 1080p, 1440p, 2160p, dan tertinggi sumber. Pengecualian per channel dapat mengikuti global kembali.
- Pergantian kualitas HLS langsung tidak mengosongkan buffer atau membuat media source baru.
- Handover, cancellation, codec cache, retensi sesi, budget CPU, buffer, retry, watchdog, dan diagnostik ditambahkan/diperbaiki.
- {unit_count} unit/API test dan {browser_count} browser test lulus. Integrasi FFmpeg nyata serta smoke produksi lulus.
- Perbaikan tidak berarti seluruh sumber bisa diputar tanpa buffering, terutama konversi FHD/4K di hardware terbatas.

## Cara memilih kualitas

1. Pengaturan → Kualitas streaming: pilih default.
2. Kualitas per channel: atur pengecualian atau pilih Ikuti global.
3. Terapkan ke semua: reset pengecualian dan terapkan pilihan global.
4. Saat menonton: tombol Kualitas streaming → Channel ini / Semua channel → Terapkan.
5. Adaptif aktif mempertahankan pilihan sebagai target/ceiling dan dapat menurunkan hasil sementara. Matikan untuk pilihan tetap, selama sumber dan batas server memungkinkan.
6. Resolusi pada video adalah resolusi terukur. Sumber HD tidak dijadikan 4K melalui label.

## Perbandingan dengan kriteria identik

Lingkungan: Node {after['environment']['node']}, {after['environment']['processors']} CPU, {after['environment']['ramMiB']} MiB, Chromium 159 headless 1440×1000. v1 berasal dari arsip awal yang tidak diubah.

Kriteria: media source baru, readyState ≥3, tidak pause, satu frame benar-benar dirender; lalu waktu media maju 0,5 detik pada source yang sama. Pengukuran satu sampel per transisi, feed live berubah; bukan benchmark statistik.

| Transisi | v1 frame awal | v2 frame awal | v1 stabil +0,5 dtk | v2 stabil +0,5 dtk | Sesi v2 dipakai ulang |
|---|---:|---:|---:|---:|---|
'''
for row in benchmark_rows:
    md += '| ' + ' | '.join(row) + ' |\n'
md += '''
Semua waktu pada tabel dalam detik. Bukti: `audit/baseline-fair.json`, `audit/after-fair.json`. Cache kembali ke channel berlaku dalam jendela retensi dan dapat dilepas jika budget dibutuhkan.

## Temuan dan tindakan

| Prioritas | Temuan | Tindakan | Lokasi kode |
|---|---|---|---|
'''
for priority, title, action, location in findings:
    md += f'| {priority} | {title} | {action} | `{location}` |\n'
md += f'''
## Uji langsung dan batas Full HD

Sumber contoh pertama terbaca 178 channel. Nat Geo HD dan CNN International dipakai untuk uji perpindahan. Hanya dua channel tersebut yang diuji langsung secara representatif, bukan seluruh daftar.

Uji produksi tambahan pada channel yang profil codec-nya telah diverifikasi, target **1080p**, adaptif aktif, video terlihat, observasi 30 detik:

- Urutan batas hasil konversi: **{quality_chain}**.
- Pilihan tersimpan tetap **{f.get('requestedQuality', '—')}p**; resolusi akhir terukur **{f.get('actualResolution', '—')}**.
- Segmen akhir source yang sama: waktu media maju **{last_clock:.3f} detik** selama **{last_wall:.3f} detik** waktu dinding.
- Frame terlewat pada interval itu: **{last_dropped}/{last_frames}**, estimasi tampil **{rendered_fps:.1f} fps**. Frame drop masih ada; ini bukan bukti rendering 30 fps tanpa gangguan.
- Diagnostik mencatat **{metrics.get('rebufferCount', 0)} kejadian buffering**, sekitar **{metrics.get('rebufferMs', 0)/1000:.2f} detik**, dan **{metrics.get('adaptiveChanges', 0)} penyesuaian kualitas**. Status saat ekspor: **{diagnostics.get('status', '—')}**.
- Setelah pemutar ditutup: **{sum(cleanup.values())} sesi aktif/starting/warm/stopping** tersisa.

Bukti mentah: `audit/adaptive-production.json`, termasuk 31 sampel bertimestamp. Server, browser headless, dan otomasi berbagi lingkungan 2 CPU; jangan menggeneralisasi hasil ini sebagai performa perangkat pengguna terpisah. Rekomendasi di lingkungan kecil: Auto + Seimbang + Adaptif. Untuk kualitas tetap FHD/4K yang konsisten, utamakan sumber native/passthrough atau sediakan kapasitas encoder yang memadai.

## Matriks validasi

| Area | Hasil |
|---|---|
| Unit, API, signature, kualitas, lifecycle, budget, retry | {unit_count} lulus |
| Browser: pustaka, kualitas global/per-channel, persistensi, import, mobile | {browser_count} lulus |
| Native 4K | Fixture asli 3840×2160 berhasil didecode; tidak menggunakan upscale |
| Pergantian kualitas langsung | Current media source tetap sama, waktu media tetap maju, tidak membuat sesi player baru |
| Gangguan segmen/offline | Pemutaran pulih pada fixture terkontrol |
| Frame pressure | Injeksi terisolasi menguji penurunan varian tanpa menulis ulang pilihan 4K |
| Konversi FFmpeg | H.264 1920×1080 + AAC diverifikasi dengan ffprobe |
| Cleanup FFmpeg | PID berakhir dan direktori media sementara hilang |
| Produksi | HTML, asset, font, parser, router media lulus |
| Console React impor | Warning controlled/uncontrolled diperbaiki dan diuji |

Skenario injeksi menggunakan fixture lokal, tidak mengganggu penyedia TV pihak ketiga. Log lengkap: `audit/unit-test-log.txt`, `audit/browser-test-log.txt`, `audit/media-integration-test-log.txt`, `audit/production-test-log.txt`; ringkasan: `audit/validation-summary.json`.

## Batas operasional yang belum hilang

'''
md += '\n'.join('- ' + item for item in limits)
md += '''

## Konfigurasi dan reproduksi

```bash
npm ci
npm run dev
# atau produksi
npm run build
NODE_ENV=production npm start
# validasi terisolasi
npm run test:audit
# opsional, membutuhkan sumber TV eksternal
npm run audit:live
```

Default: MAX_TRANSCODE_HEIGHT=1080, MAX_TRANSCODE_SESSIONS=3, FFMPEG_THREADS=2, WARM_SESSION_MS=18000. TRANSCODE_CPU_BUDGET mengikuti CPU yang tersedia, maksimal 8 secara default. Bobot audio 0,25; video ≤720p 1; 1080p 2; 1440p 3; 2160p 4. Ini admission model, bukan pengukuran persen CPU atau quota OS.

Laporan adalah audit implementasi dan pengujian internal, bukan sertifikasi keamanan independen. Gunakan playlist yang Anda memiliki izin untuk akses. Aplikasi tidak menyediakan konten atau melewati DRM/langganan.
'''
(root / 'AUDIT_STREAMING.md').write_text(md)

# Only measurements and source code references are published; no media URLs or owner tokens.
rows_html = ''.join('<tr>' + ''.join(f'<td>{escape(cell)}</td>' for cell in row) + '</tr>' for row in benchmark_rows)
findings_html = ''.join(f'<tr><td><span class="priority {p.lower()}">{p}</span></td><td><strong>{escape(title)}</strong></td><td>{escape(action)}</td><td><code>{escape(location)}</code></td></tr>' for p, title, action, location in findings)
limits_html = ''.join(f'<li>{escape(item)}</li>' for item in limits)
html = f'''<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Audit streaming · Tivora 2.0</title><style>
:root{{--bg:#111713;--panel:#1c251d;--line:#354333;--muted:#abb6a4;--text:#eef1e7;--accent:#f39a73;--green:#b6d69e}}*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--text);font:14px/1.75 system-ui,-apple-system,Segoe UI,sans-serif}}main{{max-width:1160px;margin:auto;padding:48px 38px 70px}}header{{display:flex;justify-content:space-between;gap:20px;align-items:center;padding-bottom:24px;border-bottom:1px solid var(--line)}}.brand{{font-weight:800;font-size:28px;letter-spacing:-1px}}.brand span{{color:var(--accent)}}.tag{{font-size:10px;letter-spacing:1.5px;color:var(--green);border:1px solid #4c6443;padding:7px 12px;border-radius:30px}}.eyebrow{{font-size:11px;letter-spacing:2px;color:var(--accent);margin:40px 0 12px}}h1{{font-size:44px;line-height:1.18;letter-spacing:-1.8px;max-width:810px;margin:0 0 19px}}.lead{{max-width:860px;color:var(--muted);font-size:16px}}.cards{{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:32px 0}}.card{{padding:22px;background:var(--panel);border:1px solid var(--line);border-radius:10px}}.card b{{display:block;font-size:31px;letter-spacing:-1px;color:#e4eecf}}.card span{{font-size:11px;color:var(--muted)}}.callout{{padding:22px 25px;border:1px solid #7e6040;background:#3e3022;border-radius:10px;margin:28px 0;color:#e8c9a8}}.callout strong{{display:block;color:#f4dbbc;font-size:16px;margin-bottom:7px}}h2{{font-size:23px;letter-spacing:-.6px;margin:38px 0 14px}}h3{{font-size:16px;margin:0 0 10px}}p{{margin:10px 0}}.muted{{color:var(--muted)}}.table-wrap{{overflow:auto;border:1px solid var(--line);border-radius:9px;margin:20px 0}}table{{border-collapse:collapse;width:100%;font-size:12px}}th,td{{padding:14px 15px;text-align:left;vertical-align:top;border-bottom:1px solid #33412e}}th{{background:#253320;color:#c5d6b5;font-size:10px;letter-spacing:.7px;text-transform:uppercase}}tr:last-child td{{border-bottom:0}}.benchmark td:nth-child(3),.benchmark td:nth-child(5){{color:#d0eab6;font-weight:700}}.benchmark tr:last-child{{background:#263721}}.priority{{display:inline-block;padding:3px 7px;border-radius:4px;font-size:10px;font-weight:650;background:#52402a;color:#edbc8c}}.priority.p2{{background:#33412a;color:#bed4a4}}code{{font-family:ui-monospace,monospace;font-size:10px;color:#bbc8ab;overflow-wrap:anywhere}}.findings td:nth-child(2){{min-width:190px}}.findings td:nth-child(3){{min-width:300px}}.findings td:nth-child(4){{min-width:180px}}.grid{{display:grid;grid-template-columns:1fr 1fr;gap:20px}}.box{{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:24px}}li{{padding:5px 0;color:#c1ccba}}ul,ol{{padding-left:21px;margin:8px 0}}.small{{font-size:11px;color:#99aa8e;line-height:1.9}}pre{{background:#0d140e;border:1px solid var(--line);border-radius:8px;padding:20px;overflow:auto;font:12px/1.9 ui-monospace,monospace;color:#c9deb4}}.evidence{{font:11px/1.8 ui-monospace,monospace;color:#a2b88e;background:#182313;border:1px solid var(--line);padding:17px;border-radius:8px;overflow-wrap:anywhere}}footer{{border-top:1px solid var(--line);margin-top:42px;padding-top:24px;font-size:11px;color:#8fa480}}@media(max-width:720px){{main{{padding:25px 18px 45px}}h1{{font-size:32px}}.cards{{grid-template-columns:repeat(2,1fr)}}.grid{{grid-template-columns:1fr}}header{{align-items:flex-start}}.tag{{max-width:180px;font-size:8px}}th,td{{padding:11px}}}}@media print{{body{{background:white;color:#172015;font-size:11px}}main{{padding:10px}}.card,.box,.callout,th,tr:last-child{{background:#f4f6f0!important;color:#172015}}.muted,.lead,li,.small,code,footer,.card span{{color:#46533e}}.card b{{color:#233520}}h1{{font-size:32px}}pre,.evidence{{background:#f5f5f1;color:#172015}}}}
</style></head><body><main><header><div class="brand">tivora<span>.</span></div><span class="tag">AUDIT STREAMING / V2.0</span></header><div class="eyebrow">KUALITAS · PERPINDAHAN · STABILITAS</div><h1>Pilihan lebih fleksibel.<br>Perpindahan lebih terukur.</h1><p class="lead">Kualitas global dan per channel sudah tersedia. Lifecycle pemutar, cache, buffer, konversi, dan pemulihan diaudit serta diperbaiki. Batas yang masih bergantung perangkat dan penyedia tidak disembunyikan.</p><div class="cards"><div class="card"><b>HD–4K</b><span>Target kualitas, mengikuti sumber</span></div><div class="card"><b>{unit_count}</b><span>Unit / API test lulus</span></div><div class="card"><b>{browser_count}</b><span>Browser test lulus</span></div><div class="card"><b>0</b><span>Sesi tersisa setelah cleanup</span></div></div><div class="callout"><strong>Catatan penting: belum semua kualitas bisa dijamin lancar.</strong>Konversi/render Full HD masih menunjukkan frame drop pada lab bersama 2 CPU. Mode adaptif dapat menurunkan hasil tanpa mengubah preferensi. 4K native diuji dengan fixture; bukan klaim playlist contoh menyediakan 4K atau konversi 4K realtime sudah teruji.</div>
<h2>01 — Cara memakai pengaturan baru</h2><div class="grid"><section class="box"><h3>Sekali untuk semua channel</h3><ol><li>Buka <b>Pengaturan → Kualitas streaming</b>.</li><li>Pilih Auto, SD, HD, Full HD, QHD, 4K, atau tertinggi sumber.</li><li>Gunakan <b>Terapkan ke semua</b> untuk mereset pengecualian.</li></ol></section><section class="box"><h3>Berbeda untuk tiap channel</h3><ol><li>Atur pada <b>Kualitas per channel</b>, atau tombol kualitas di pemutar.</li><li>Pilih lingkup <b>Channel ini</b>.</li><li>Pilih <b>Ikuti global</b> untuk menghapus pengecualian.</li></ol></section></div><p class="muted">Adaptif aktif menyesuaikan hingga target pilihan. Nonaktifkan untuk pilihan tetap, sejauh sumber dan batas server memungkinkan. Resolusi aktual tetap ditampilkan terpisah dari target.</p>
<h2>02 — Perbandingan pada sumber asli</h2><p>v1 dari arsip asli dan v2 diuji dengan kriteria yang sama. Waktu pertama adalah frame yang telah dirender; kolom stabil menambah bukti waktu media maju 0,5 detik. Semua angka dalam detik.</p><div class="table-wrap"><table class="benchmark"><thead><tr><th>Transisi</th><th>v1 frame awal</th><th>v2 frame awal</th><th>v1 stabil</th><th>v2 stabil</th><th>Reuse v2</th></tr></thead><tbody>{rows_html}</tbody></table></div><p class="small">Satu sampel per transisi; dua channel, feed live berubah. Bukan SLA atau rata-rata statistik. Retensi sampai 18 detik bersifat best effort. Run diagnostik lain juga mencatat cold start di atas 20 detik. Lingkungan: 2 CPU, 3931 MiB, Node 22.23.1, Chromium 159 headless.</p><div class="evidence">audit/baseline-fair.json · audit/after-fair.json<br>{escape(before['measuredAt'])} → {escape(after['measuredAt'])}</div>
<h2>03 — Temuan yang diperbaiki</h2><div class="table-wrap"><table class="findings"><thead><tr><th>Prioritas</th><th>Temuan</th><th>Tindakan</th><th>Referensi implementasi</th></tr></thead><tbody>{findings_html}</tbody></table></div>
<h2>04 — Apa yang terjadi saat Full HD membebani lab?</h2><div class="grid"><section class="box"><h3>Hasil produksi, bukan label</h3><p>Target tersimpan <b>{escape(str(f.get('requestedQuality', '—')))}p</b>. Jalur adaptif: <b>{quality_chain}</b>. Resolusi akhir terukur <b>{escape(f.get('actualResolution', '—'))}</b>.</p><p>Pada interval source terakhir, media maju <b>{last_clock:.3f} dtk</b> selama <b>{last_wall:.3f} dtk</b>. Frame drop <b>{last_dropped}/{last_frames}</b> tetap teramati, sekitar <b>{rendered_fps:.1f} fps tampil</b>.</p></section><section class="box"><h3>Batasnya tetap dicatat</h3><p>{metrics.get('rebufferCount', 0)} kejadian buffering, sekitar {metrics.get('rebufferMs', 0)/1000:.2f} detik; {metrics.get('adaptiveChanges', 0)} penyesuaian kualitas. Status saat ekspor: <b>{escape(diagnostics.get('status', '—'))}</b>.</p><p>Setelah pemutar ditutup: <b>{sum(cleanup.values())} sesi tersisa</b>. Observasi 30 detik ini tidak membuktikan stabilitas 24 jam atau 30/60 fps tanpa drop.</p></section></div><div class="evidence">audit/adaptive-production.json — 31 sampel waktu, video terlihat, target 1080p, adaptif aktif.<br>Profil codec yang sebelumnya terverifikasi digunakan; server, browser, dan otomasi berbagi CPU.</div>
<h2>05 — Validasi akhir</h2><div class="grid"><div class="box"><h3>Yang lulus</h3><ul><li>{unit_count} unit/API test.</li><li>{browser_count} browser test: global/per-channel, persistensi, kualitas langsung tanpa ganti media source, zapping, offline, gangguan segmen, impor dan mobile.</li><li>4K sintetis 3840×2160 didecode sungguhan.</li><li>FFmpeg: H.264 1920×1080 + AAC, PID dan temp file dibersihkan.</li><li>Smoke produksi: HTML, asset, font, parser dan router media.</li></ul></div><div class="box"><h3>Bukti dan reproduksi</h3><p class="small">Validasi selesai: {escape(validation['finishedAt'])}. Injeksi gangguan memakai fixture lokal, bukan penyedia TV pihak ketiga.</p><pre>npm ci\nnpm run test:audit\n\n# Live test opsional\nnpm run audit:live</pre><p class="small">Ringkasan dan log berada pada folder audit/. Laporan rinci tersedia di AUDIT_STREAMING.md.</p></div></div>
<h2>06 — Batas dan rekomendasi operasional</h2><ul>{limits_html}</ul><p><b>Rekomendasi:</b> mulai dari Auto + Seimbang + Adaptif. Gunakan varian native/passthrough bila tersedia. Untuk konversi FHD/4K yang konsisten, gunakan kapasitas encoder yang memadai; jangan menaikkan batas konfigurasi tanpa uji beban.</p><footer>Tivora 2.0 · Audit implementasi dan pengujian internal, bukan sertifikasi independen. Gunakan hanya playlist yang Anda memiliki izin untuk akses. Tidak menyediakan konten atau melewati DRM/langganan.</footer></main></body></html>'''
(root / 'audit-streaming.html').write_text(html)

hashes = {}
for folder in ['src', 'lib']:
    for file in sorted((root / folder).rglob('*')):
        if file.is_file(): hashes[str(file.relative_to(root))] = hashlib.sha256(file.read_bytes()).hexdigest()
for name in ['server.js', 'package.json', 'package-lock.json', 'vite.config.js']:
    hashes[name] = hashlib.sha256((root / name).read_bytes()).hexdigest()
(audit / 'source-checksums.json').write_text(json.dumps(hashes, indent=2))
print(f'Created audit-streaming.html and AUDIT_STREAMING.md; {unit_count} unit/API tests, {browser_count} browser tests verified.')
