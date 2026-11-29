import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const child = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: '3102', NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let output = '';
let browser;
const result = { version, measuredAt: new Date().toISOString(), samples: [], pageErrors: [], warnings: [] };
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server not ready: ${output.slice(-1200)}`)), 30000);
    child.stdout.on('data', chunk => { output += chunk; if (String(chunk).includes('Tivora ready')) { clearTimeout(timeout); resolve(); } });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('error', reject);
  });
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => result.pageErrors.push(error.message));
  let ownerId;
  const acquisitions = [];
  page.on('request', request => { if (request.url().includes('/api/compat/acquire')) ownerId = request.postDataJSON().ownerId; });
  page.on('response', async response => { if (response.url().includes('/api/compat/acquire')) { const data = await response.json().catch(() => ({})); acquisitions.push({ status: response.status(), reused: data.reused, mode: data.mode, maxHeight: data.maxHeight, error: data.error }); } });
  await page.goto('http://127.0.0.1:3102', { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.channel-name').first().waitFor({ timeout: 40000 });
  for (const [index, name] of ['Nat Geo HD', 'CNN International', 'Nat Geo HD'].entries()) {
    const previous = await page.locator('video').count() ? await page.locator('video').evaluate(video => video.currentSrc) : '';
    const before = acquisitions.length;
    const started = Date.now();
    if (index === 0) await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
    else {
      await page.getByRole('textbox', { name: 'Cari channel di pemutar' }).fill(name);
      await page.locator('.player-channel-item').filter({ hasText: name }).first().click();
    }
    try {
      await page.waitForFunction(old => {
        const video = document.querySelector('video');
        return (video && video.currentSrc !== old && video.readyState >= 3 && !video.paused && video.currentTime > 1) || Boolean(document.querySelector('.error-state'));
      }, previous, { timeout: 55000 });
      const state = await page.locator('video').evaluate(video => ({ resolution: `${video.videoWidth}x${video.videoHeight}`, readyState: video.readyState, paused: video.paused, audioBytes: video.webkitAudioDecodedByteCount, error: document.querySelector('.error-state')?.textContent || null }));
      result.samples.push({ name, revisit: index === 2, startupMs: Date.now() - started, acquisitions: acquisitions.slice(before), ...state });
    } catch (error) { result.samples.push({ name, startupMs: Date.now() - started, error: error.message.split('\n')[0], acquisitions: acquisitions.slice(before) }); }
  }
  if (!await page.locator('.error-state').count()) {
    await page.getByRole('button', { name: 'Kualitas streaming', exact: true }).click();
    await page.getByRole('button', { name: 'Full HD · 1080p', exact: true }).click();
    const started = Date.now();
    await page.getByRole('button', { name: 'Terapkan ke channel', exact: true }).click();
    try {
      await page.waitForFunction(() => { const video = document.querySelector('video'); return video?.videoHeight === 1080 && video.readyState >= 3 && !video.paused; }, null, { timeout: 55000 });
      result.fullHD = { success: true, applyMs: Date.now() - started, ...(await page.locator('video').evaluate(video => ({ width: video.videoWidth, height: video.videoHeight, audioBytes: video.webkitAudioDecodedByteCount }))) };
      await page.getByRole('button', { name: 'Tutup pengaturan kualitas', exact: true }).click();
      await page.locator('.video-stage').evaluate(element => element.scrollIntoView({ block: 'center' }));
      const initial = await page.locator('video').evaluate(video => ({ time: video.currentTime, dropped: video.getVideoPlaybackQuality().droppedVideoFrames, frames: video.getVideoPlaybackQuality().totalVideoFrames, rect: { top: video.getBoundingClientRect().top, bottom: video.getBoundingClientRect().bottom, viewport: innerHeight } }));
      const observationStart = Date.now();
      await new Promise(resolve => setTimeout(resolve, 12000));
      result.stability = { observedMs: Date.now() - observationStart, videoVisibility: initial.rect, ...(await page.locator('video').evaluate((video, start) => ({ secondsAdvanced: video.currentTime - start.time, readyState: video.readyState, paused: video.paused, droppedFrames: video.getVideoPlaybackQuality().droppedVideoFrames - start.dropped, totalFrames: video.getVideoPlaybackQuality().totalVideoFrames - start.frames, error: video.error?.message || null }), initial)) };
    } catch { result.fullHD = { success: false, error: await page.locator('.error-state').allTextContents() }; }
    await page.getByRole('button', { name: 'Statistik streaming', exact: true }).click();
    await page.screenshot({ path: new URL('../artifacts/player-v2-audit.png', import.meta.url).pathname, fullPage: true, animations: 'disabled' });
  }
  await page.getByRole('button', { name: 'Tutup pemutar', exact: true }).click();
  if (ownerId) {
    await expect.poll(async () => {
      const status = await page.request.get('http://127.0.0.1:3102/api/compat/status', { headers: { 'X-Tivora-Owner': ownerId } });
      result.sessionsAfterClose = await status.json();
      return result.sessionsAfterClose.active + result.sessionsAfterClose.starting + result.sessionsAfterClose.warm + result.sessionsAfterClose.stopping;
    }, { timeout: 8000 }).toBe(0);
  }
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await page.screenshot({ path: new URL('../artifacts/settings-v2-desktop.png', import.meta.url).pathname, fullPage: true, animations: 'disabled' });
} catch (error) { result.error = error.message; }
finally {
  await browser?.close();
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await mkdir(new URL('../audit/', import.meta.url), { recursive: true });
  await writeFile(new URL(`../audit/${process.env.AUDIT_OUTPUT || 'after-live.json'}`, import.meta.url), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
