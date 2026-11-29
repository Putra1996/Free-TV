import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const base = 'http://127.0.0.1:3106';
const child = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '3106', NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
const result = { version: '2.0.0', measuredAt: new Date().toISOString(), mode: 'production', scenario: 'Verified codec profile, requested 1080p, adaptive enabled, video visible, 30-second observation', timeline: [], acquisitions: [], pageErrors: [] };
let browser;
let owner;
try {
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('startup timeout')), 15000); child.stdout.on('data', chunk => { if (String(chunk).includes('Tivora ready')) { clearTimeout(timer); resolve(); } }); child.stderr.on('data', () => {}); });
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => result.pageErrors.push(error.message));
  page.on('request', request => { if (request.url().endsWith('/api/compat/acquire')) owner = request.postDataJSON().ownerId; });
  page.on('response', async response => { if (response.url().endsWith('/api/compat/acquire')) { const value = await response.json().catch(() => ({})); result.acquisitions.push({ status: response.status(), mode: value.mode, maxHeight: value.maxHeight, reused: value.reused, error: value.error }); } });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('.channel-name').first().waitFor({ timeout: 40000 });
  await page.evaluate(() => {
    const sources = JSON.parse(localStorage.getItem('tivora.playlists.v1'));
    const channel = sources.flatMap(source => source.channels).find(channel => channel.name === 'Nat Geo HD');
    localStorage.setItem('tivora.settings.v1', JSON.stringify({ quality: '1080', adaptive: true, bufferProfile: 'balanced', autoplay: true, muted: false, compatibility: true, rememberCodec: true }));
    localStorage.setItem('tivora.codec-profiles.v2', JSON.stringify({ [channel.id]: { mode: 'full', at: Date.now() } }));
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Mulai menonton', exact: true }).click();
  await expect.poll(() => page.locator('video').evaluate(video => video.readyState), { timeout: 45000 }).toBeGreaterThanOrEqual(3);
  await page.locator('.video-stage').evaluate(element => element.scrollIntoView({ block: 'center' }));
  const started = Date.now();
  let previousSrc;
  let sourceSequence = 0;
  for (let i = 0; i <= 30; i++) {
    const point = await page.locator('video').evaluate(video => {
      const quality = video.getVideoPlaybackQuality();
      return { src: video.currentSrc, time: video.currentTime, width: video.videoWidth, height: video.videoHeight, readyState: video.readyState, paused: video.paused, frames: quality.totalVideoFrames, dropped: quality.droppedVideoFrames, error: video.error?.message || null };
    });
    if (point.src !== previousSrc) { sourceSequence++; previousSrc = point.src; }
    delete point.src;
    result.timeline.push({ wallMs: Date.now() - started, sourceSequence, ...point });
    if (i < 30) await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const last = result.timeline.at(-1);
  const tail = result.timeline.filter(point => point.sourceSequence === last.sourceSequence && point.wallMs >= last.wallMs - 8000);
  const first = tail[0];
  result.final = { actualResolution: `${last.width}x${last.height}`, requestedQuality: await page.evaluate(() => JSON.parse(localStorage.getItem('tivora.settings.v1')).quality), sameSourceTailMs: last.wallMs - first.wallMs, mediaSecondsAdvanced: last.time - first.time, totalFrames: last.frames - first.frames, droppedFrames: last.dropped - first.dropped, readyState: last.readyState, paused: last.paused };
  await page.getByRole('button', { name: 'Statistik streaming', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Unduh diagnostik', exact: true }).click();
  const downloaded = await downloading;
  let text = '';
  for await (const chunk of await downloaded.createReadStream()) text += chunk;
  result.diagnostics = JSON.parse(text);
  await page.screenshot({ path: new URL('../artifacts/adaptive-production.png', import.meta.url).pathname, animations: 'disabled' });
  await page.getByRole('button', { name: 'Tutup pemutar', exact: true }).click();
  await expect.poll(async () => {
    const state = await (await page.request.get(base + '/api/compat/status', { headers: { 'X-Tivora-Owner': owner } })).json();
    result.cleanup = { active: state.active, warm: state.warm, starting: state.starting, stopping: state.stopping };
    return state.active + state.warm + state.starting + state.stopping;
  }, { timeout: 8000 }).toBe(0);
} catch (error) { result.error = error.message; }
finally { await browser?.close(); try { process.kill(-child.pid, 'SIGTERM'); } catch {} await writeFile(new URL('../audit/adaptive-production.json', import.meta.url), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ ...result, timeline: `${result.timeline.length} timestamped samples saved in audit/adaptive-production.json` }, null, 2)); }
