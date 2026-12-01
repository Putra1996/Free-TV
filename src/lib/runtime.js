function detectInitialStaticHost() {
  if (globalThis.__TIVORA_STATIC_HOST__ === true) return true;
  if (typeof globalThis.location === 'undefined') return false;
  return /\.(?:github\.io|vercel\.app|netlify\.app|pages\.dev)$/i.test(globalThis.location.hostname || '');
}

let staticHost = detectInitialStaticHost();

export function isStaticHost() {
  return staticHost || globalThis.__TIVORA_STATIC_HOST__ === true;
}

export function markStaticHost() {
  staticHost = true;
}

export function setStaticHostForTests(value) {
  staticHost = Boolean(value);
}

export function isMissingApiResponse(response) {
  if (!response || ![404, 405, 501].includes(response.status)) return false;
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  return !contentType.includes('application/json');
}

export function assetUrl(relativePath) {
  const clean = String(relativePath || '').replace(/^\/+/, '');
  const base = globalThis.__TIVORA_ASSET_BASE__ || (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
  return `${base.endsWith('/') ? base : `${base}/`}${clean}`;
}
