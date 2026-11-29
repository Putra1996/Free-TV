import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cleanHeaders } from './upstream.mjs';

export function createMediaSigner(key = process.env.STREAM_SIGNING_KEY || randomBytes(32).toString('hex'), now = () => Date.now()) {
  const digest = value => createHmac('sha256', key).update(value).digest('base64url');
  return {
    fingerprint(url, headers = {}) { return digest(JSON.stringify([url, cleanHeaders(headers)])); },
    sign(url, headers = {}, kind = 'stream') {
      const token = Buffer.from(JSON.stringify({ url, headers: cleanHeaders(headers), kind, expires: now() + 12 * 60 * 60 * 1000 })).toString('base64url');
      return `/api/${kind}?token=${token}&signature=${digest(token)}`;
    },
    verify(query, kind = 'stream') {
      const { token, signature } = query || {};
      if (typeof token !== 'string' || token.length > 20000 || typeof signature !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw new Error('Sesi pemutar tidak valid. Buka kembali channel.');
      const expected = digest(token);
      if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error('Sesi pemutar tidak valid. Buka kembali channel.');
      let value;
      try { value = JSON.parse(Buffer.from(token, 'base64url').toString()); } catch { throw new Error('Sesi pemutar tidak valid.'); }
      if (!Number.isFinite(value.expires) || value.expires < now() || value.kind !== kind || typeof value.url !== 'string') throw new Error('Sesi pemutar berakhir. Buka kembali channel.');
      const url = new URL(value.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Alamat sumber tidak didukung.');
      return { ...value, headers: cleanHeaders(value.headers) };
    },
  };
}

export function rewriteManifest(content, baseUrl, headers, sign) {
  const proxied = value => {
    if (value.startsWith('data:')) return value;
    const absolute = new URL(value, baseUrl);
    if (!['http:', 'https:'].includes(absolute.protocol)) throw new Error('Protokol siaran ini tidak didukung pemutar web.');
    return sign(absolute.href, headers);
  };
  return content.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_match, uri) => `URI="${proxied(uri)}"`);
    return proxied(trimmed);
  }).join('\n');
}
