import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

const dnsCache = new Map();
const dnsPending = new Map();
const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 16, maxTotalSockets: 128, maxFreeSockets: 8, timeout: 20000 });
const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 16, maxTotalSockets: 128, maxFreeSockets: 8, timeout: 20000 });

export function isPublicAddress(value) {
  try {
    let address = ipaddr.parse(value);
    if (address.kind() === 'ipv6' && address.isIPv4MappedAddress()) address = address.toIPv4Address();
    return address.range() === 'unicast';
  } catch { return false; }
}

async function publicAddresses(hostname) {
  const cached = dnsCache.get(hostname);
  if (cached && cached.expires > Date.now()) return cached.addresses;
  if (dnsPending.has(hostname)) return dnsPending.get(hostname);
  const lookup = (async () => {
    let timeout;
    try {
      const addresses = await Promise.race([
        dns.lookup(hostname, { all: true, verbatim: false }),
        new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Pencarian domain sumber terlalu lama.')), 5000); }),
      ]);
      if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) throw new Error('Alamat jaringan lokal atau internal tidak diizinkan. Gunakan sumber publik.');
      if (dnsCache.size >= 500) dnsCache.delete(dnsCache.keys().next().value);
      dnsCache.set(hostname, { addresses, expires: Date.now() + 60000 });
      return addresses;
    } finally { clearTimeout(timeout); dnsPending.delete(hostname); }
  })();
  dnsPending.set(hostname, lookup);
  return lookup;
}

export async function resolvePublicUrl(value) {
  let url;
  if (typeof value !== 'string' || value.length > 10000) throw new Error('URL tidak valid atau terlalu panjang.');
  try { url = new URL(value); } catch { throw new Error('URL tidak valid. Gunakan alamat lengkap http:// atau https://.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Hanya URL HTTP/HTTPS tanpa kredensial dalam alamat yang didukung.');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await publicAddresses(hostname);
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) throw new Error('Alamat jaringan lokal atau internal tidak diizinkan. Gunakan sumber publik.');
  return { url, address: addresses[0] };
}

export function cleanHeaders(input = {}, targetUrl = null) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  let defaultUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Tivora/2.1';
  let defaultReferer = '';
  let defaultOrigin = '';
  if (targetUrl) {
    try {
      const host = (typeof targetUrl === 'string' ? new URL(targetUrl) : targetUrl).hostname.toLowerCase();
      if (host.endsWith('.mm.oxygen.id') || host.endsWith('.oxygen.id')) {
        defaultUa = 'Oxygen TV/5.9 (Linux;Android 10) ExoPlayerLib/2.12.2';
      } else if (host.endsWith('.dens.tv') || host === 'dens.tv') {
        defaultUa = 'DENSGO';
        defaultReferer = 'https://www.dens.tv/';
        defaultOrigin = 'https://www.dens.tv';
      } else if (host.endsWith('.rctiplus.id')) {
        defaultReferer = 'https://www.rctiplus.com/';
        defaultOrigin = 'https://www.rctiplus.com';
      } else if (host.endsWith('.mncnow.id') || host.endsWith('.visionplus.id')) {
        defaultReferer = 'https://www.visionplus.id/';
        defaultOrigin = 'https://www.visionplus.id';
      } else if (host.endsWith('.cnnindonesia.com')) {
        defaultReferer = 'https://www.cnnindonesia.com/';
        defaultOrigin = 'https://www.cnnindonesia.com';
      } else if (host.endsWith('.cnbcindonesia.com')) {
        defaultReferer = 'https://www.cnbcindonesia.com/';
        defaultOrigin = 'https://www.cnbcindonesia.com';
      } else if (host.endsWith('.detik.com')) {
        defaultReferer = 'https://20.detik.com/';
        defaultOrigin = 'https://20.detik.com';
      }
    } catch {}
  }
  const result = { 'user-agent': defaultUa, accept: '*/*' };
  if (defaultReferer) result.referer = defaultReferer;
  if (defaultOrigin) result.origin = defaultOrigin;
  for (const key of ['user-agent', 'referer', 'origin']) {
    if (typeof value[key] === 'string' && value[key].trim() && value[key].length <= 2048 && !/[\r\n\0]/.test(value[key])) result[key] = value[key];
  }
  return result;
}

function sameCookieScope(hostA = '', hostB = '') {
  const a = String(hostA).toLowerCase().replace(/\.$/, '');
  const b = String(hostB).toLowerCase().replace(/\.$/, '');
  if (!a || !b) return false;
  if (a === b) return true;
  if (isIP(a) || isIP(b)) return false;
  const partsA = a.split('.');
  const partsB = b.split('.');
  const tailLen = partsA.at(-1)?.length === 2 && (partsA.at(-2)?.length || 0) <= 3 ? 3 : 2;
  if (partsA.length < tailLen || partsB.length < tailLen) return false;
  return partsA.slice(-tailLen).join('.') === partsB.slice(-tailLen).join('.');
}

function mergeSetCookieHeader(existingCookie = '', setCookieHeader) {
  const jar = new Map();
  for (const part of String(existingCookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  const items = Array.isArray(setCookieHeader) ? setCookieHeader : (setCookieHeader ? [setCookieHeader] : []);
  for (const raw of items) {
    const pair = String(raw || '').split(';')[0]?.trim() || '';
    const eq = pair.indexOf('=');
    if (eq > 0 && !/[\r\n\0]/.test(pair)) {
      jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  return [...jar.entries()].slice(-12).map(([k, v]) => `${k}=${v}`).join('; ');
}

export async function requestPublic(value, { headers = {}, range, signal, redirects = 0, timeoutMs = 15000, allowRedirects = true, _redirectCookie = '' } = {}) {
  if (redirects > 10) throw new Error('Terlalu banyak pengalihan pada sumber playlist.');
  if (signal?.aborted) throw new DOMException('Permintaan dibatalkan.', 'AbortError');
  const { url, address } = await resolvePublicUrl(value);
  if (signal?.aborted) throw new DOMException('Permintaan dibatalkan.', 'AbortError');
  const response = await new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'GET', signal, agent: url.protocol === 'https:' ? httpsAgent : httpAgent,
      headers: {
        ...cleanHeaders(headers, url),
        ...(typeof _redirectCookie === 'string' && _redirectCookie && !/[\r\n\0]/.test(_redirectCookie) ? { cookie: _redirectCookie } : {}),
        ...(typeof range === 'string' && /^bytes=\d*-\d*$/.test(range) ? { range } : {}),
        'accept-encoding': 'identity',
      },
      // Public cached DNS answers remain pinned to the connection. Redirects are checked again.
      lookup: (_hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
      timeout: timeoutMs,
    }, upstream => { clearTimeout(deadline); resolve(upstream); });
    const deadline = setTimeout(() => request.destroy(new Error(`Sumber tidak merespons dalam ${Math.round(timeoutMs / 1000)} detik.`)), timeoutMs);
    request.on('timeout', () => request.destroy(new Error('Sumber berhenti mengirim data.')));
    request.on('error', error => { clearTimeout(deadline); reject(error); });
    request.on('close', () => clearTimeout(deadline));
    request.end();
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
    const location = response.headers.location;
    const setCookies = response.headers['set-cookie'];
    response.destroy();
    if (!allowRedirects) throw new Error('Sumber playlist mengalihkan ke alamat lain.');
    if (!location) throw new Error('Alamat pengalihan sumber tidak tersedia.');
    const nextUrl = new URL(location, url);
    const nextCookie = sameCookieScope(url.hostname, nextUrl.hostname)
      ? mergeSetCookieHeader(_redirectCookie, setCookies)
      : '';
    return requestPublic(nextUrl.href, { headers, range, signal, redirects: redirects + 1, timeoutMs, allowRedirects, _redirectCookie: nextCookie });
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.destroy();
    const error = new Error(response.statusCode === 404
      ? 'Sumber tidak ditemukan (404). Periksa URL atau minta playlist terbaru dari penyedia.'
      : response.statusCode === 401 || response.statusCode === 403
        ? `Sumber menolak akses (${response.statusCode}). Periksa izin atau masa berlaku playlist Anda.`
        : `Server sumber mengembalikan status ${response.statusCode}. Coba lagi nanti.`);
    error.upstreamStatus = response.statusCode;
    throw error;
  }
  return { response, finalUrl: url.href };
}

export async function readLimited(response, maxBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let length = 0;
  const deadline = setTimeout(() => response.destroy(new Error('Sumber terlalu lama mengirimkan data.')), 20000);
  try {
    for await (const chunk of response) {
      length += chunk.length;
      if (length > maxBytes) { response.destroy(); throw new Error('File melebihi batas ukuran yang diizinkan.'); }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { clearTimeout(deadline); }
}

export function closeUpstreamConnections() {
  httpAgent.destroy();
  httpsAgent.destroy();
  dnsCache.clear();
}
