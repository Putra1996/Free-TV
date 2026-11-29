import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const distHtmlPath = path.join(distDir, 'index.html');
const pagesDir = path.join(root, 'pages-bundle');

const html = fs.readFileSync(distHtmlPath, 'utf8');
const jsMatch = /(?:src|href)="\.?\/?(assets\/index-[^"]+\.js)"/.exec(html);
const cssMatch = /href="\.?\/?(assets\/index-[^"]+\.css)"/.exec(html);

if (!jsMatch || !cssMatch) {
  throw new Error('Could not locate built Vite entry assets in dist/index.html');
}

fs.rmSync(pagesDir, { recursive: true, force: true });
fs.mkdirSync(pagesDir, { recursive: true });
fs.cpSync(path.join(distDir, 'assets'), path.join(pagesDir, 'assets'), { recursive: true });
fs.copyFileSync(path.join(distDir, cssMatch[1]), path.join(pagesDir, 'app.css'));

const bootCode = [
  'globalThis.__TIVORA_STATIC_HOST__ = true;',
  "globalThis.__TIVORA_ASSET_BASE__ = new URL('../public/', import.meta.url).href;",
  `import('./${jsMatch[1]}');`,
  '',
].join('\n');
fs.writeFileSync(path.join(pagesDir, 'boot.js'), bootCode, 'utf8');

const normalizedServerHtml = html
  .replace(/(src|href)="\.\/(assets\/[^"]+)"/g, '$1="/$2"')
  .replace(/href="\.\/favicon\.svg"/g, 'href="/favicon.svg"')
  .replace(/href="\.\/fonts\/fonts\.css"/g, 'href="/fonts/fonts.css"');
fs.writeFileSync(distHtmlPath, normalizedServerHtml, 'utf8');
