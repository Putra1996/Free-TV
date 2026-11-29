import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
const child = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '3103', NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let browser;
const timeline = [];
const origin = 'http://127.0.0.1:3103';
const started = Date.now();
const hash = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 10);
let owner;
const labels = new Map();
try {
  await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('startup timeout')), 30000); child.stdout.on('data', data => { if (String(data).includes('Tivora ready')) { clearTimeout(t); resolve(); } }); child.stderr.on('data', () => {}); });
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('request', request => {
    if (request.url().endsWith('/api/compat/acquire')) {
      const data = request.postDataJSON(); owner = data.ownerId;
      if (!labels.has(data.requestId)) labels.set(data.requestId, labels.size + 1);
      const token = new URL(data.streamUrl, origin).searchParams.get('token');
      const decoded = JSON.parse(Buffer.from(token, 'base64url').toString());
      timeline.push({ t: Date.now() - started, type: 'acquire-request', label: labels.get(data.requestId), owner: hash(owner), source: hash(decoded.url), headers: hash(JSON.stringify(decoded.headers)), kind: data.kind, mode: data.mode, quality: data.quality, isLive: data.isLive });
    }
    if (request.url().endsWith('/api/compat/release')) { const data = request.postDataJSON(); timeline.push({ t: Date.now() - started, type: 'release-request', label: labels.get(data.requestId), warm: data.warm }); }
  });
  page.on('response', async response => {
    try {
      if (response.url().endsWith('/api/compat/acquire')) { const data = await response.json(); timeline.push({ t: Date.now() - started, type: 'acquired', label: labels.get(data.requestId), status: response.status(), reused: data.reused, mode: data.mode, diagnostics: data.diagnostics, error: data.error }); }
      if (response.url().endsWith('/api/compat/release') && owner) {
        const snapshot = await (await page.request.get(origin + '/api/compat/status', { headers: { 'X-Tivora-Owner': owner } })).json();
        timeline.push({ t: Date.now() - started, type: 'released-snapshot', snapshot });
      }
    } catch {}
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.locator('.channel-name').first().waitFor({ timeout: 40000 });
  for (const [index, name] of ['Nat Geo HD', 'CNN International', 'Nat Geo HD'].entries()) {
    const old = index ? await page.locator('video').evaluate(video => video.currentSrc) : '';
    if (!index) await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
    else { await page.getByRole('textbox', { name: 'Cari channel di pemutar' }).fill(name); await page.locator('.player-channel-item').filter({ hasText: name }).first().click(); }
    await page.waitForFunction(previous => { const v = document.querySelector('video'); return (v?.currentSrc !== previous && v?.readyState >= 3 && !v.paused && v.currentTime > 1) || document.querySelector('.error-state'); }, old, { timeout: 55000 });
    const snapshot = await (await page.request.get(origin + '/api/compat/status', { headers: { 'X-Tivora-Owner': owner } })).json();
    timeline.push({ t: Date.now() - started, type: 'playing', channel: name, label: await page.locator('.video-live-label').allTextContents(), snapshot });
  }
  await page.getByRole('button', { name: 'Tutup pemutar', exact: true }).click();
} catch (error) { timeline.push({ error: error.message }); }
finally { await browser?.close(); try { process.kill(-child.pid, 'SIGTERM'); } catch {} await writeFile(new URL('../audit/warm-cache-debug.json', import.meta.url), JSON.stringify(timeline, null, 2)); console.log(JSON.stringify(timeline, null, 2)); }
