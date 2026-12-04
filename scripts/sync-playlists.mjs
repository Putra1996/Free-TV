import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_SOURCES, extractRedirectUrl, isRecognizedPlaylist, unwrapPlaylistPayload } from '../lib/playlist.mjs';
import { curateKnownMirrorIdentities, inspectBundledMirror } from '../lib/catalog-curation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'katalog');
fs.mkdirSync(outDir, { recursive: true });

const IPTV_USER_AGENTS = [
  'OTT Navigator/1.7.4.1 (Linux; Android 13)',
  'GeulisTV/2.0 (Linux; Android 13; ExoPlayerLib/2.19.1)',
  'Dalvik/2.1.0 (Linux; U; Android 13; OTT Navigator Build/TP1A.220624.014)',
  'ExoPlayerLib/2.19.1 (Linux; Android 13)',
  'TiviMate/5.1.0 (Android 13)',
  'Lavf/60.16.100',
  'VLC/3.0.20 LibVLC/3.0.20',
  'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
];

function fetchRawOnce(rawUrl, userAgent, redirectsLeft = 8, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (redirectsLeft < 0) {
      reject(new Error('Too many HTTP redirects'));
      return;
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (err) {
      reject(err);
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: false,
        headers: {
          'User-Agent': userAgent,
          Accept: '*/*',
          'Accept-Encoding': 'gzip, deflate',
          Connection: 'close',
        },
      },
      res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).href;
          resolve(fetchRawOnce(nextUrl, userAgent, redirectsLeft - 1, timeoutMs));
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { statusCode: res.statusCode }));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', chunk => {
          total += chunk.length;
          if (total > 12 * 1024 * 1024) {
            req.destroy(new Error('Playlist exceeds 12 MB limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            let buf = Buffer.concat(chunks);
            const enc = String(res.headers['content-encoding'] || '').toLowerCase();
            if (enc.includes('gzip') || (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b)) {
              buf = zlib.gunzipSync(buf);
            } else if (enc.includes('deflate')) {
              try { buf = zlib.inflateSync(buf); } catch { buf = zlib.inflateRawSync(buf); }
            }
            resolve({ body: buf.toString('utf8'), finalUrl: parsed.href });
          } catch (err) {
            reject(err);
          }
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
    req.end();
  });
}

function absolutizeM3uUrls(m3uText, baseUrl) {
  if (!baseUrl) return m3uText;
  return m3uText
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      const pipeIdx = trimmed.indexOf('|');
      const urlPart = pipeIdx >= 0 ? trimmed.slice(0, pipeIdx).trim() : trimmed;
      const suffix = pipeIdx >= 0 ? trimmed.slice(pipeIdx) : '';
      if (/^https?:\/\//i.test(urlPart)) return line;
      try {
        const resolved = new URL(urlPart, baseUrl).href;
        return `${resolved}${suffix}`;
      } catch {
        return line;
      }
    })
    .join('\n');
}

async function syncSingleSource(source) {
  let targetUrl = source.url;
  let lastReason = 'unreachable';

  for (let hop = 0; hop < 4; hop++) {
    let redirectedTo = null;
    for (const ua of IPTV_USER_AGENTS) {
      try {
        const { body, finalUrl } = await fetchRawOnce(targetUrl, ua);
        const unwrapped = unwrapPlaylistPayload(body);
        if (isRecognizedPlaylist(unwrapped)) {
          const normalized = unwrapped.trimStart().startsWith('#') || unwrapped.trimStart().startsWith('<')
            ? absolutizeM3uUrls(unwrapped, finalUrl)
            : unwrapped;
          // Reject formats the curation pass cannot prune and fail closed on
          // quarantined URLs, keeping the existing curated copy for review.
          const inspected = inspectBundledMirror(normalized, { baseUrl: finalUrl, title: source.name });
          if (!inspected.ok) return inspected;
          if (inspected.channels > 0) {
            // Runtime identity repair must also be reflected in the raw mirror.
            const curated = curateKnownMirrorIdentities(normalized);
            const checked = inspectBundledMirror(curated.content, { baseUrl: finalUrl, title: source.name });
            if (!checked.ok || checked.channels !== inspected.channels) {
              return { ok: false, reason: 'Curated mirror could not be validated; manual review required' };
            }
            return { ...checked, content: curated.content, finalUrl, ua };
          }
        }
        const redir = extractRedirectUrl(unwrapped, finalUrl);
        if (redir && redir !== targetUrl) {
          redirectedTo = redir;
          break;
        }
        lastReason = `non-playlist payload (${body.slice(0, 60).replace(/\s+/g, ' ')})`;
      } catch (err) {
        lastReason = err.message;
      }
    }
    if (redirectedTo) {
      targetUrl = redirectedTo;
      continue;
    }
    break;
  }

  return { ok: false, reason: lastReason };
}

const manifestPath = path.join(outDir, 'manifest.json');
let existingManifest = {};
try {
  existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch {}

const summary = { updatedAt: new Date().toISOString(), sources: { ...(existingManifest.sources || {}) } };

for (const source of EXAMPLE_SOURCES) {
  if (!source.slug) continue;
  process.stdout.write(`Syncing [${source.slug}] ${source.url} ... `);
  const res = await syncSingleSource(source);
  const filePath = path.join(outDir, `${source.slug}.m3u`);
  if (res.ok) {
    fs.writeFileSync(filePath, res.content, 'utf8');
    summary.sources[source.slug] = {
      name: source.name,
      url: source.url,
      channels: res.channels,
      syncedAt: new Date().toISOString(),
      ua: res.ua,
      status: 'ok',
    };
    console.log(`OK (${res.channels} channels via ${res.ua.split(' ')[0]})`);
  } else {
    const keptExisting = fs.existsSync(filePath);
    summary.sources[source.slug] = {
      ...(summary.sources[source.slug] || {}),
      name: source.name,
      url: source.url,
      lastAttemptAt: new Date().toISOString(),
      status: keptExisting ? 'cached' : 'unavailable',
      note: res.reason,
    };
    console.log(`SKIP (${res.reason})${keptExisting ? ' [kept cached copy]' : ''}`);
  }
}

fs.writeFileSync(manifestPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log('Saved manifest to', manifestPath);
