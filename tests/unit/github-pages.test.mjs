import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, sortRecommended, timeAgo } from '../../src/lib/library.js';
import { PlaybackClient } from '../../src/lib/playback-client.js';
import { setStaticHostForTests } from '../../src/lib/runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createGitHubPagesMirror() {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
  return http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>405 Not Allowed</body></html>');
      return;
    }
    if (!reqUrl.pathname.startsWith('/Free-TV/')) {
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>404 Not Found</body></html>');
      return;
    }
    const rel = reqUrl.pathname.slice('/Free-TV/'.length) || 'index.html';
    const filePath = path.resolve(root, rel);
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>404 Not Found</body></html>');
      return;
    }
    res.writeHead(200, { 'content-type': mime[path.extname(filePath)] || 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
  });
}

test('GitHub Pages /Free-TV/ subpath serves root index.html, CSS, fonts, hero image, and all JS chunks without 404s', async () => {
  assert.equal(fs.existsSync(path.join(root, '.nojekyll')), true, '.nojekyll must exist at repo root');
  const server = createGitHubPagesMirror();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const pageBase = `http://127.0.0.1:${server.address().port}/Free-TV/`;
  try {
    const htmlRes = await fetch(pageBase);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /background:#121313/);

    const links = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map(match => match[1]);
    assert.ok(links.length >= 4);
    for (const ref of links) {
      const target = new URL(ref, pageBase).href;
      const res = await fetch(target);
      assert.equal(res.status, 200, `Expected 200 for ${ref} -> ${target}`);
    }

    const fontsCssUrl = new URL('./public/fonts/fonts.css', pageBase).href;
    const fontsCss = await (await fetch(fontsCssUrl)).text();
    const fontFiles = [...fontsCss.matchAll(/url\(([^)]+)\)/g)].map(match => match[1].replace(/['"]/g, ''));
    assert.equal(fontFiles.length, 10);
    for (const fontRef of fontFiles) {
      const res = await fetch(new URL(fontRef, fontsCssUrl).href);
      assert.equal(res.status, 200, `Expected 200 for font ${fontRef}`);
    }

    const bootUrl = new URL('./pages-bundle/boot.js', pageBase).href;
    const bootCode = await (await fetch(bootUrl)).text();
    const entryMatch = /import\('([^']+)'\)/.exec(bootCode);
    assert.ok(entryMatch, 'boot.js imports built entry bundle');
    const entryUrl = new URL(entryMatch[1], bootUrl).href;
    const entryRes = await fetch(entryUrl);
    assert.equal(entryRes.status, 200);

    const staticPublicBase = new URL('../public/', bootUrl).href;
    const heroRes = await fetch(new URL('images/fjord-hero.jpg', staticPublicBase).href);
    assert.equal(heroRes.status, 200);

    const entryJs = await entryRes.text();
    const chunkRefs = [...entryJs.matchAll(/\.\/([A-Za-z0-9_-]+\.js)/g)].map(match => `./${match[1]}`);
    assert.ok(chunkRefs.some(ref => ref.includes('Player-')));
    for (const chunkRef of new Set(chunkRefs)) {
      const chunkRes = await fetch(new URL(chunkRef, entryUrl).href);
      assert.equal(chunkRes.status, 200, `Expected 200 for lazy/vendor chunk ${chunkRef}`);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('static host mode parses uploaded/pasted M3U, fetches CORS playlists, and plays streams directly without /api server', async () => {
  try {
    setStaticHostForTests(false);
    const mockFetch = async (url, options = {}) => {
      if (String(url).startsWith('/api/')) {
        return new Response('<!doctype html><html>404 GitHub Pages</html>', { status: 404, headers: { 'content-type': 'text/html' } });
      }
      if (String(url) === 'https://iptv.example/id.m3u') {
        assert.equal(options.method, 'GET');
        return new Response('#EXTM3U\n#EXTINF:-1 tvg-logo="https://iptv.example/logo.png" group-title="Berita",TVRI Nasional HD\nhttps://iptv.example/live/tvri.m3u8\n', { status: 200, headers: { 'content-type': 'audio/x-mpegurl' } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const remote = await api('/api/playlist', { name: 'TV Indonesia', url: 'https://iptv.example/id.m3u' }, undefined, mockFetch);
    assert.equal(remote.channels.length, 1);
    assert.equal(remote.channels[0].name, 'TVRI Nasional HD');
    assert.equal(remote.channels[0].logoUrl, 'https://iptv.example/logo.png');

    const local = await api('/api/playlist/file', { name: 'Tempel', filename: 'tempel.m3u8', content: '#EXTM3U\n#EXTINF:-1,Stream Uji\nhttps://iptv.example/test.m3u8' }, undefined, mockFetch);
    assert.equal(local.channels.length, 1);

    const client = new PlaybackClient({ fetchImpl: mockFetch });
    const source = await client.source({ id: 'ch-tvri', name: 'TVRI', url: 'https://iptv.example/live/tvri.m3u8', headers: {} });
    assert.equal(source.direct, true);
    assert.equal(source.kind, 'hls');
    assert.equal(source.streamUrl, 'https://iptv.example/live/tvri.m3u8');
    assert.equal(source.capabilities.transcoding, false);

    setStaticHostForTests(true);
    const ordered = sortRecommended([
      { id: 'ch-locked', name: 'RCTI HD', url: 'https://cdn.example/locked.m3u8', headers: { referer: 'https://portal.example/' } },
      { id: 'ch-open', name: 'RCTI HD (Publik)', url: 'https://cdn.example/open.m3u8', headers: {} },
    ], { 'ch-open': 'online' });
    assert.equal(ordered[0].id, 'ch-open');
    assert.equal(timeAgo(undefined), 'Baru saja');
    assert.equal(timeAgo(NaN), 'Baru saja');
    assert.equal(typeof timeAgo(Date.now() - 86400 * 3000), 'string');
  } finally {
    setStaticHostForTests(false);
  }
});
