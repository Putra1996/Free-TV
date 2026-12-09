import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { createApplication, attachStaticServing } from '../../server.js';
import healthHandler from '../../api/health.js';

const root = process.cwd();
const readJson = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));

function request(base, urlPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}${urlPath}`, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function startStaticFixture() {
  const service = createApplication({ port: 0, signingKey: 'static-delivery-test' });
  attachStaticServing(service.app, root);
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  service.setPort(server.address().port);
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    end: async () => {
      await service.close();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

test('aset statis dikirim gzip saat klien menerimanya (Docker/PM2 hemat ±70%)', async () => {
  const fixture = await startStaticFixture();
  try {
    const html = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8');
    const entry = /assets\/(index-[^"]+\.js)/.exec(html)?.[1];
    assert.ok(entry, 'bundel entry harus ada di dist/index.html');
    const raw = fs.readFileSync(path.join(root, 'dist/assets', entry));

    const plain = await request(fixture.base, `/assets/${entry}`);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined, 'tanpa Accept-Encoding tidak boleh digzip');
    assert.equal(plain.body.byteLength, raw.byteLength);

    const zipped = await request(fixture.base, `/assets/${entry}`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(zipped.status, 200);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.match(String(zipped.headers.vary || ''), /Accept-Encoding/i, 'Vary wajib agar cache tidak salah saji');
    assert.deepEqual(zlib.gunzipSync(zipped.body), raw, 'isi hasil dekompresi harus identik');
    assert.ok(zipped.body.byteLength < raw.byteLength * 0.6, `gzip harus jauh lebih kecil (${zipped.body.byteLength} vs ${raw.byteLength})`);

    const catalog = await request(fixture.base, '/katalog/utama.json', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(catalog.status, 200);
    assert.equal(catalog.headers['content-encoding'], 'gzip');
    assert.ok(JSON.parse(zlib.gunzipSync(catalog.body).toString('utf8')).channels.length > 100);
  } finally {
    await fixture.end();
  }
});

test('aset ber-hash di-cache permanen, katalog JSON memakai stale-while-revalidate', async () => {
  const fixture = await startStaticFixture();
  try {
    const html = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8');
    const entry = /assets\/(index-[^"]+\.js)/.exec(html)?.[1];
    const asset = await request(fixture.base, `/assets/${entry}`);
    assert.match(String(asset.headers['cache-control']), /immutable/);
    const catalog = await request(fixture.base, '/katalog/utama.json');
    assert.match(String(catalog.headers['cache-control']), /max-age=3600/);
  } finally {
    await fixture.end();
  }
});

test('vercel.json memberi cache jangka panjang untuk aset ber-hash dan SWR untuk katalog', () => {
  const config = readJson('vercel.json');
  assert.equal(config.outputDirectory, 'dist');
  const rule = source => config.headers.find(entry => entry.source === source);
  const cacheOf = source => rule(source)?.headers.find(header => header.key === 'Cache-Control')?.value || '';

  assert.match(cacheOf('/assets/(.*)'), /immutable/, 'aset ber-hash harus immutable 1 tahun');
  assert.match(cacheOf('/assets/(.*)'), /max-age=31536000/);
  assert.match(cacheOf('/katalog/(.*)'), /stale-while-revalidate/, 'katalog 1,2 MB tidak boleh direvalidasi setiap kunjungan');
  assert.match(cacheOf('/fonts/(.*)'), /max-age=\d+/);

  const global = cacheOf('/(.*)');
  const keys = (rule('/(.*)')?.headers || []).map(header => header.key);
  assert.ok(keys.includes('X-Content-Type-Options'), 'header keamanan berlaku untuk semua respons');
  assert.ok(keys.includes('Referrer-Policy'));
  assert.equal(global === undefined || global === '', true, 'aturan catch-all tidak boleh menimpa cache aset');
});

test('endpoint kesehatan edge membalas JSON tanpa data sensitif', async () => {
  const ok = await healthHandler(new Request('https://free-tv-seven.vercel.app/api/health'));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.app, 'Tivora');
  assert.equal(typeof body.version, 'string');
  assert.equal('email' in body, false);

  const head = await healthHandler(new Request('https://free-tv-seven.vercel.app/api/health', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const post = await healthHandler(new Request('https://free-tv-seven.vercel.app/api/health', { method: 'POST' }));
  assert.equal(post.status, 405);
});

test('robots.txt dan sitemap.xml tersedia serta menunjuk domain produksi', () => {
  const robots = fs.readFileSync(path.join(root, 'public/robots.txt'), 'utf8');
  const sitemap = fs.readFileSync(path.join(root, 'public/sitemap.xml'), 'utf8');
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, /Disallow: \/api\//);
  assert.match(robots, /Sitemap: https:\/\/free-tv-seven\.vercel\.app\/sitemap\.xml/);
  assert.match(sitemap, /<loc>https:\/\/free-tv-seven\.vercel\.app\/<\/loc>/);
  assert.match(sitemap, /<\?xml version="1\.0" encoding="UTF-8"\?>/);
});

test('kepala dokumen memuat metadata berbagi tanpa gambar berat', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<meta name="color-scheme" content="dark light" \/>/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /name="twitter:card"/);
  assert.equal(html.includes('og:image'), false, 'jangan memuat gambar pratinjau berat');
});

test('manifest PWA valid dan bisa dipasang tanpa aset gambar berat', () => {
  const manifest = readJson('public/manifest.webmanifest');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'id');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.equal(manifest.icons.length >= 1, true, 'manifest butuh minimal satu ikon');
  assert.equal(manifest.icons[0].type, 'image/svg+xml');
  assert.ok(fs.existsSync(path.join(root, 'public/favicon.svg')), 'ikon manifest harus ada');

  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\.\/public\/manifest\.webmanifest" \/>/);
  const built = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  assert.match(built, /rel="manifest"/, 'hasil build harus tetap memuat manifest');
});
