import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const player = fs.readFileSync(path.join(root, 'src/components/Player.jsx'), 'utf8');
const receiver = fs.readFileSync(path.join(root, 'public/cast-receiver.html'), 'utf8');
const sender = fs.readFileSync(path.join(root, 'src/lib/cast-sender.js'), 'utf8');

test('receiver Cast memakai framework CAF v3, bukan SDK receiver v2 yang usang', () => {
  assert.match(receiver, /cast_receiver_framework\.js/, 'memuat CAF receiver framework');
  assert.equal(/cast\.receiver\.PlayerManager/.test(receiver), false, 'tidak memakai cast.receiver.* (v2)');
  assert.match(receiver, /<cast-media-player/, 'memakai elemen cast-media-player');
  assert.match(receiver, /context\.start\(options\)/, 'receiver dijalankan lewat context.start');
  assert.match(receiver, /disableIdleTimeout:\s*true/, 'TV tidak mati sendiri saat jeda');
  assert.match(receiver, /useShakaForHls:\s*!preferNativeHls/, 'HLS IPTV diputar lewat Shaka, bisa dimatikan dengan ?nativeHls=1');
  assert.equal(/backdrop-filter/.test(receiver.replace(/\/\*[\s\S]*?\*\//g, '')), false, 'tanpa backdrop-filter (merusak lapisan video Chromecast)');
});

test('receiver membetulkan tipe media sebelum memutar dan melaporkan status ke HP', () => {
  assert.match(receiver, /setMessageInterceptor\(cast\.framework\.messages\.MessageType\.LOAD/);
  assert.match(receiver, /media\.contentId = url/, 'contentId diisi ulang');
  assert.match(receiver, /video\/mp2t/, 'MPEG-TS dikenali');
  assert.match(receiver, /application\/x-mpegurl/);
  assert.match(receiver, /cast\.framework\.messages\.StreamType\.LIVE/, 'siaran langsung');
  assert.match(receiver, /urn:x-cast:com\.putra\.freetv/, 'namespace pesan sama dengan pemancar');
  assert.match(receiver, /tell\(\{ type: 'error'/, 'error dikirim balik ke pemancar');
});

test('pemancar menyiapkan CastContext satu kali dan memuat media satu kali', () => {
  const listeners = sender.match(/addEventListener\(cast\.framework\.CastContextEventType\.SESSION_STATE_CHANGED/g) || [];
  assert.equal(listeners.length, 1, 'listener sesi hanya didaftarkan sekali');
  assert.match(sender, /if \(context\) return \{ ready: true \};/, 'CastContext tidak disiapkan ulang');

  // requestSession() tidak memuat media; pemuatan hanya dari SESSION_STARTED.
  const requestBlock = /function request\(\) \{[\s\S]*?\n  \}/.exec(sender);
  assert.ok(requestBlock, 'fungsi request ditemukan');
  assert.equal(/load\(/.test(requestBlock[0]), false, 'tidak ada LOAD ganda saat membuka sesi');
  assert.match(requestBlock[0], /context\.requestSession\(\)/);
  assert.match(sender, /session\.addMessageListener\(CAST_NAMESPACE/, 'mendengarkan pesan receiver khusus');
  assert.match(sender, /if \(current\?\.url && loadedChannelId !== current\.id\) load\(current\);/, 'kanal aktif dimuat sekali saat sesi dimulai');
});

test('kegagalan total menutup sesi supaya TV tidak tertahan di splash receiver', () => {
  assert.match(sender, /const fail = reason => \{/);
  assert.match(sender, /abandoned = true;\s*try \{\s*context\?\.endCurrentSession\?\.\(true\);/, 'sesi diakhiri setelah semua percobaan habis');
  assert.match(sender, /fail\(`\$\{reason\} Tidak ada server lain yang bisa dipakai Chromecast\.`\)/);
  assert.match(player, /castControllerRef\.current\?\.stop\(\)/, 'tombol Cast bisa memutus sesi');
});

test('batas tunggu bertingkat dan tidak memutus saat masih buffering', () => {
  assert.match(sender, /castStartTimeoutMs\(index\)/, 'batas tunggu per percobaan');
  assert.match(sender, /state === chrome\.cast\.media\.PlayerState\.BUFFERING/, 'buffering dianggap masih hidup');
  assert.match(sender, /if \(bufferHits < 3\) \{ bufferHits \+= 1; armWatchdog\(\); \}/, 'perpanjangan dibatasi agar tidak menunggu selamanya');
  assert.match(sender, /if \(playing\) return;/, 'tidak memutus siaran yang sudah berjalan');
});

test('logika Cast dimuat malas agar bundel pemutar tetap ringan', () => {
  assert.match(player, /import\('\.\.\/lib\/cast-sender\.js'\)/, 'modul Cast diimpor dinamis saat tombol ditekan');
  assert.equal(/from '\${'.*cast-sender/.test(player), false);
  assert.equal(/loadCastSdk/.test(player), false, 'pemuat SDK tidak lagi di bundel pemutar');
  assert.equal(/buildCastMedia/.test(player), false, 'penyusun URL tidak lagi di bundel pemutar');
});
test('panel diagnostik menampilkan receiver dan bisa menyimpan App ID', () => {
  assert.match(player, /<span>Receiver Cast<\/span>/, 'baris receiver ada');
  assert.match(player, /<CastAppIdForm appId=\{castAppId\} onSave=\{onSaveCastAppId\} \/>/);
  assert.match(player, /CAST_APP_ID_STORAGE_KEY/, 'App ID disimpan di localStorage');
  assert.match(player, /VITE_CAST_RECEIVER_APP_ID/, 'App ID bisa datang dari env build');
  assert.match(player, /get\('castAppId'\)/, 'App ID bisa lewat parameter URL sekali pakai');
});
