import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const root = new URL('../', import.meta.url);
const packageInfo = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
if (packageInfo.version !== '1.0.0') throw new Error('Baseline ini hanya untuk arsip v1. Gunakan tests/benchmark-playback.mjs untuk perbandingan versi berikutnya.');
const child = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: '3101', NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let output = '';
let browser;
const result = { version: '1.0.0', measuredAt: new Date().toISOString(), samples: [], pageErrors: [] };
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Baseline server not ready: ${output.slice(-1500)}`)), 30000);
    child.stdout.on('data', data => { output += data; if (String(data).includes('Tivora ready')) { clearTimeout(timeout); resolve(); } });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
  });
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => result.pageErrors.push(error.message));
  let acquisitions = 0;
  page.on('request', request => { if (request.url().includes('/media-compat/session')) acquisitions++; });
  await page.goto('http://127.0.0.1:3101', { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.channel-name').first().waitFor({ timeout: 40000 });
  for (const [index, name] of ['Nat Geo HD', 'CNN International', 'Nat Geo HD'].entries()) {
    const previousSource = await page.locator('video').count() ? await page.locator('video').evaluate(video => video.currentSrc) : '';
    const before = acquisitions;
    const started = Date.now();
    if (index === 0) await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
    else {
      await page.getByRole('textbox', { name: 'Cari channel di pemutar' }).fill(name);
      await page.locator('.player-channel-item').filter({ hasText: name }).first().click();
    }
    try {
      await page.waitForFunction(previous => {
        const video = document.querySelector('video');
        return (video && video.currentSrc !== previous && video.readyState >= 3 && !video.paused && video.currentTime > 1) || Boolean(document.querySelector('.error-state'));
      }, previousSource, { timeout: 55000 });
      const state = await page.locator('video').evaluate(video => ({ resolution: `${video.videoWidth}x${video.videoHeight}`, audioBytes: video.webkitAudioDecodedByteCount, readyState: video.readyState, paused: video.paused, error: document.querySelector('.error-state')?.textContent || null }));
      result.samples.push({ name, revisit: index === 2, startupMs: Date.now() - started, conversions: acquisitions - before, ...state });
    } catch (error) { result.samples.push({ name, startupMs: Date.now() - started, error: error.message.split('\n')[0] }); }
  }
  await page.getByRole('button', { name: 'Tutup pemutar', exact: true }).click();
} catch (error) { result.error = error.message; }
finally {
  await browser?.close();
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await mkdir(new URL('../audit/', import.meta.url), { recursive: true });
  await writeFile(new URL('../audit/baseline.json', import.meta.url), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
