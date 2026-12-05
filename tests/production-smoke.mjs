import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const port = 3100;
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: new URL('../', import.meta.url),
  env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', chunk => { log += chunk.toString(); });
child.stderr.on('data', chunk => { log += chunk.toString(); });

try {
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Production startup timed out: ${log}`)), 15000);
    child.stdout.on('data', chunk => { if (chunk.toString().includes('Tivora ready')) { clearTimeout(deadline); resolve(); } });
    child.once('error', reject);
    child.once('exit', code => { if (code !== null) { clearTimeout(deadline); reject(new Error(`Production process exited ${code}: ${log}`)); } });
  });
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);
  const html = await (await fetch(base)).text();
  assert.match(html, /Putra|Tivora/);
  const asset = /src="([^"]+\.js)"/.exec(html)?.[1];
  assert.ok(asset, 'Built JavaScript entry exists');
  assert.equal((await fetch(base + asset)).status, 200);
  assert.equal((await fetch(`${base}/images/fjord-hero.jpg`)).status, 200);
  assert.equal((await fetch(`${base}/fonts/fonts.css`)).status, 200);
  const parsed = await fetch(`${base}/api/playlist/file`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'smoke.m3u', content: '#EXTM3U\n#EXTINF:-1,Production Test\nhttps://media.example.com/live.m3u8' }),
  });
  assert.equal(parsed.status, 200);
  assert.equal((await parsed.json()).channels.length, 1);
  const guard = await fetch(`${base}/api/compat/acquire`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ streamUrl: 'not-a-proxy-url' }),
  });
  assert.equal(guard.status, 422);
  console.log('Production smoke test passed: HTML, assets, fonts, playlist parser, and compatibility router.');
} finally {
  child.kill('SIGTERM');
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
}
