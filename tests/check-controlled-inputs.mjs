import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';
import { testPlaylist } from './support/browser-fixtures.mjs';
const child = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '3104', NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let browser;
try {
  await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('startup timeout')), 30000); child.stdout.on('data', chunk => { if (String(chunk).includes('Tivora ready')) { clearTimeout(t); resolve(); } }); child.stderr.on('data', () => {}); });
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  let step = 'opening';
  const warnings = [];
  page.on('console', async message => { if (message.type() === 'error' && message.text().includes('controlled')) warnings.push({ step, text: message.text(), location: message.location() }); });
  await page.route('**/api/playlist', route => route.fulfill({ json: testPlaylist }));
  await page.goto('http://127.0.0.1:3104', { waitUntil: 'networkidle' });
  step = 'open import'; await page.locator('.add-playlist-button').click();
  step = 'choose file tab'; await page.getByRole('tab', { name: 'Unggah file' }).click();
  step = 'select file'; await page.getByLabel('Pilih file playlist', { exact: true }).setInputFiles({ name: 'test.m3u', mimeType: 'audio/x-mpegurl', buffer: Buffer.from('#EXTM3U\n#EXTINF:-1,Test\nhttps://media.example/test.m3u8') });
  step = 'submit'; await page.getByRole('button', { name: 'Tambahkan playlist', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  console.log('Controlled input audit:', JSON.stringify(warnings, null, 2));
} finally { await browser?.close(); try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
