import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Pengguna mengeluh TVRI/MNCTV/GTV/SCTV "delay lumayan baru berhasil". Jalur
// yang terukur lewat /api/diag: manifest ke CDN dingin ~2,2 s, permintaan kedua
// ~0,34 s. Jadi handshake relay + cold-start edge adalah biaya terbesar sebelum
// segmen pertama; modul playback-warm memanaskannya saat kartu disentuh.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RELAY = 'https://relay.test';

function installDom({ nativeHls = true } = {}) {
  const links = [];
  globalThis.document = {
    head: { appendChild: node => { links.push(node); return node; } },
    createElement: tag => (tag === 'video'
      ? { canPlayType: () => (nativeHls ? 'maybe' : '') }
      : { tagName: String(tag).toUpperCase(), rel: '', href: '', crossOrigin: '' }),
  };
  globalThis.localStorage = {
    getItem: key => (key === 'tivora.cloudflare-relay-url.v1' ? RELAY : null),
    setItem() {},
    removeItem() {},
  };
  return links;
}

test('menyentuh channel memanaskan relay/CDN sekali saja per URL', async () => {
  const links = installDom();
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return { ok: false, status: 502 };
  };
  const { warmPlayback } = await import('../../src/lib/playback-warm.js');

  const channel = { id: 'tvri', url: 'https://ott-balancer.tvri.go.id/live/eds/Nasional/hls/Nasional.m3u8' };
  await warmPlayback(channel);

  // preconnect ke relay dan ke origin channel (dns-prefetch hanya pendamping).
  const hrefs = links.map(link => `${link.rel}:${link.href}`);
  assert.ok(hrefs.includes('preconnect:https://relay.test'), 'relay harus di-preconnect');
  assert.ok(hrefs.includes('preconnect:https://ott-balancer.tvri.go.id'), 'origin channel harus di-preconnect');

  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    `${RELAY}?url=${encodeURIComponent(channel.url)}`,
    'manifest yang sama dengan pemutaran harus dihangatkan lewat relay',
  );
  assert.equal(requests[0].options.credentials, 'omit');

  // Sentuhan kedua tidak boleh mengulang permintaan atau menumpuk <link>.
  await warmPlayback(channel);
  assert.equal(requests.length, 1, 'warm-up tidak boleh berulang per channel');
  assert.equal(links.filter(link => link.rel === 'preconnect').length, 2, 'preconnect tetap idempoten');

  // Base relay yang sudah membawa query memakai '&url=' agar tetap valid.
  globalThis.localStorage.getItem = key => (key === 'tivora.cloudflare-relay-url.v1' ? `${RELAY}/?r=1` : null);
  await warmPlayback(channel);
  assert.equal(requests.length, 2, 'relay berbeda berarti target hangat berbeda');
  assert.ok(requests[1].url.startsWith(`${RELAY}/?r=1&url=`), `base ber-query harus memakai &url=, dapat ${requests[1].url}`);
  assert.equal(links.filter(link => link.rel === 'preconnect').length, 2, 'origin relay yang sama tidak di-preconnect ulang');
});

test('URL tidak valid diabaikan tanpa melempar error', async () => {
  installDom();
  globalThis.fetch = async () => { throw new Error('tidak boleh dipanggil'); };
  const { warmPlayback } = await import('../../src/lib/playback-warm.js');
  assert.equal(await warmPlayback(null), null);
  assert.equal(await warmPlayback({ id: 'x', url: 'bukan-url' }), null);
});

test('pemutar hanya menyentuh satu permintaan hangat dan menunggu gambar jalan sebelum probe cadangan', () => {
  const app = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  assert.match(app, /import\('\.\/lib\/playback-warm\.js'\)/, 'hover harus memicu modul pemanas');

  const player = fs.readFileSync(path.join(root, 'src/components/Player.jsx'), 'utf8');
  assert.match(player, /if \(status !== 'playing'\) return;/, 'probe server cadangan menunggu status playing');
  assert.match(player, /\.slice\(0, 4\)/, 'probe cadangan dibatasi empat server');
  assert.match(player, /setTimeout\(\(\) => \{\n\s+for \(const srv of unprobed\)/, 'probe cadangan diberi jeda');

  const engine = fs.readFileSync(path.join(root, 'src/lib/playback-engine.js'), 'utf8');
  assert.match(engine, /abrEwmaDefaultEstimate: Math\.min\(this\.client\.bandwidth\(\)/, 'estimasi awal dibatasi');

  for (const rel of ['index.html', 'tv.html']) {
    const html = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.match(html, /rel="preconnect" href="https:\/\/lively-meadow-c248\.puraputra04\.workers\.dev"/, `${rel} harus preconnect ke relay`);
  }
});
