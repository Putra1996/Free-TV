import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { chromium } from '@playwright/test';

const root = path.resolve(process.argv[2] || new URL('../', import.meta.url).pathname);
const outputFile = path.resolve(process.argv[3] || new URL(`../audit/benchmark-${Date.now()}.json`, import.meta.url).pathname);
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const port = 3105;
const child = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: String(port), NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
const result = { version, measuredAt: new Date().toISOString(), criteria: 'New media source, readyState >= 3, unpaused, a rendered video frame, then 0.5 seconds of media-time advancement on the same source.', environment: { node: process.version, processors: os.availableParallelism(), ramMiB: Math.round(os.totalmem() / 1024 / 1024), browser: 'Chromium 159, headless, 1440x1000' }, samples: [], pageErrors: [] };
let browser;
try {
  await new Promise((resolve, reject) => { let output = ''; const timer = setTimeout(() => reject(new Error(output.slice(-2000))), 30000); child.stdout.on('data', data => { output += data; if (String(data).includes('Tivora ready')) { clearTimeout(timer); resolve(); } }); child.stderr.on('data', data => { output += data; }); child.on('error', reject); });
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const acquisitions = [];
  page.on('pageerror', error => result.pageErrors.push(error.message));
  page.on('response', async response => {
    if (response.url().includes('/media-compat/session') || response.url().endsWith('/api/compat/acquire')) {
      const data = await response.json().catch(() => ({}));
      acquisitions.push({ status: response.status(), mode: data.mode, reused: Boolean(data.reused) });
    }
  });
  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.channel-name').first().waitFor({ timeout: 40000 });
  for (const [index, name] of ['Nat Geo HD', 'CNN International', 'Nat Geo HD'].entries()) {
    const previous = index ? await page.locator('video').evaluate(video => video.currentSrc) : '';
    const acquisitionIndex = acquisitions.length;
    const started = Date.now();
    if (!index) await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
    else { await page.getByRole('textbox', { name: 'Cari channel di pemutar' }).fill(name); await page.locator('.player-channel-item').filter({ hasText: name }).first().click(); }
    let sample;
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.waitForFunction(previous => { const video = document.querySelector('video'); return (video?.currentSrc !== previous && video?.readyState >= 3 && !video.paused) || Boolean(document.querySelector('.error-state')); }, previous, { timeout: 50000 });
      if (await page.locator('.error-state').count()) { sample = { name, error: await page.locator('.error-state').innerText() }; break; }
      const frame = await page.locator('video').evaluate(video => new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), 2500);
        if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => { clearTimeout(timer); resolve({ src: video.currentSrc, time: video.currentTime, at: Date.now() }); });
        else { clearTimeout(timer); resolve({ src: video.currentSrc, time: video.currentTime, at: Date.now() }); }
      }));
      if (!frame) continue;
      await page.waitForFunction(({ src, time }) => { const video = document.querySelector('video'); return video?.currentSrc !== src || Boolean(document.querySelector('.error-state')) || (!video.paused && video.currentTime >= time + 0.5); }, frame, { timeout: 15000 });
      const current = await page.locator('video').evaluate(video => ({ src: video.currentSrc, time: video.currentTime, readyState: video.readyState, width: video.videoWidth, height: video.videoHeight, audioBytes: video.webkitAudioDecodedByteCount, paused: video.paused }));
      if (current.src !== frame.src || current.readyState < 3 || current.paused || current.time < frame.time + 0.5) continue;
      sample = { name, revisit: index === 2, firstFrameMs: frame.at - started, stableReadyMs: Date.now() - started, resolution: `${current.width}x${current.height}`, audioBytes: current.audioBytes, acquisitions: acquisitions.slice(acquisitionIndex) };
      break;
    }
    result.samples.push(sample || { name, error: 'No stable frame within four codec attempts.' });
  }
  await page.getByRole('button', { name: 'Tutup pemutar', exact: true }).click();
} catch (error) { result.error = error.message; }
finally {
  await browser?.close();
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await mkdir(path.dirname(outputFile), { recursive: true });
  await writeFile(outputFile, JSON.stringify(result, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(result, null, 2));
}
