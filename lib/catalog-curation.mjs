import { isQuarantinedStreamUrl, knownCatalogIdentity, parseM3U, parseM3uInfoLine, resolveIndonesianStationIdentity, stripUnbalancedTrailingParens } from './playlist.mjs';

function mirrorLineUrl(line) {
  const trimmed = line.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const rawUrl = stripUnbalancedTrailingParens(trimmed.split('|', 1)[0]).replace(/&amp;/gi, '&');
  try { return new URL(rawUrl).href; } catch { return null; }
}

export function inspectBundledMirror(content, { baseUrl, title = 'Playlist' } = {}) {
  if (!/^\s*#(?:EXTM3U|EXTINF|KODIPROP)\b/im.test(String(content || ''))) {
    return { ok: false, reason: 'Unsupported mirror format; manual review required' };
  }
  let parsed;
  try {
    // Read one past the largest supported mirror so a truncated parse is
    // rejected rather than silently overlooking a quarantined entry.
    parsed = parseM3U(content, { baseUrl, title, deduplicate: false, maxChannels: 30001 });
  } catch {
    return { ok: false, reason: 'Invalid channel playlist; manual review required' };
  }
  if (parsed.isStream) return { ok: false, reason: 'Source is a single stream, not a channel playlist' };
  // Pruning operates on one absolute URL per line. Reject other layouts before
  // replacing the safe mirror, rather than accepting data we cannot curate.
  const lines = String(content).split(/\r?\n/);
  const rawUrls = lines.filter(line => /^https?:\/\//i.test(line.trim())).map(mirrorLineUrl);
  const embeddedDirective = lines.some(line => /\S[ \t]+#(?:EXTINF|EXTVLCOPT|KODIPROP|EXTHTTP|EXTGRP)[:\s]/i.test(line));
  if (parsed.channels.length >= 30001 || parsed.skipped || embeddedDirective || parsed.channels.length !== rawUrls.length
    || parsed.channels.some((channel, index) => channel.url !== rawUrls[index])) {
    return { ok: false, reason: 'Unsupported or oversized channel playlist; manual review required' };
  }
  if (parsed.channels.some(channel => isQuarantinedStreamUrl(channel.url))) {
    return { ok: false, reason: 'Quarantined stream present; manual review required' };
  }
  return { ok: true, channels: new Set(parsed.channels.map(channel => channel.url)).size };
}

function quoteAttribute(value) {
  const text = String(value);
  if (!text.includes('"')) return `"${text}"`;
  if (!text.includes("'")) return `'${text}'`;
  throw new Error('Cannot safely serialize playlist metadata; manual review required');
}

// Keep authoritative provider/TVRI identities in the downloadable M3U too, not
// only in the app's parser. Preserve playback-related attributes and directives,
// but drop unverified logos, EPG IDs and event dates from the corrected entries.
export function curateKnownMirrorIdentities(input) {
  const lines = String(input || '').split(/\r?\n/);
  const output = [];
  let pending = [];
  let corrected = 0;
  for (const line of lines) {
    const href = mirrorLineUrl(line);
    if (!href) { pending.push(line); continue; }
    const known = knownCatalogIdentity(href);
    const url = new URL(href);
    const tvriName = url.hostname.toLowerCase() === 'ott-balancer.tvri.go.id'
      ? resolveIndonesianStationIdentity('', { url: href }) : '';
    if (known || tvriName) {
      let infoIndex = -1;
      for (let i = pending.length - 1; i >= 0; i--) {
        if (/^\s*#EXTINF:/i.test(pending[i])) { infoIndex = i; break; }
      }
      const info = infoIndex >= 0 ? parseM3uInfoLine(pending[infoIndex]) : null;
      const attributes = { ...(info?.attributes || {}) };
      for (const key of ['tvg-id', 'tvg-name', 'tvg-logo', 'tvg-start', 'tvg-end', 'tvg-expire']) delete attributes[key];
      attributes['group-title'] = known?.group || 'TV Indonesia';
      const name = known?.name || resolveIndonesianStationIdentity(info?.name || '', { url: href });
      const serialized = Object.entries(attributes).map(([key, value]) => `${key}=${quoteAttribute(value)}`).join(' ');
      const replacement = `#EXTINF:-1${serialized ? ` ${serialized}` : ''},${name}`;
      if (infoIndex >= 0) {
        if (pending[infoIndex] !== replacement) corrected++;
        pending[infoIndex] = replacement;
      } else {
        pending.push(replacement);
        corrected++;
      }
    }
    output.push(...pending, line);
    pending = [];
  }
  output.push(...pending);
  return { content: output.join('\n'), corrected };
}

// Preserve the directives associated with each M3U entry, but drop the entire
// entry (including KODIPROP/EXTVLCOPT preceding it) when its URL is held back.
// This is used only for the repository's bundled mirrors, not user imports.
export function pruneQuarantinedM3u(input, shouldQuarantine = isQuarantinedStreamUrl) {
  const lines = String(input || '').split(/\r?\n/);
  const output = [];
  let pending = [];
  let removed = 0;
  for (const line of lines) {
    if (/^\s*#EXTM3U\b/i.test(line) && output.length === 0 && pending.length === 0) {
      output.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      pending.push(line);
      continue;
    }
    const href = mirrorLineUrl(line);
    if (href && shouldQuarantine(href)) {
      removed++;
      pending = [];
      continue;
    }
    output.push(...pending, line);
    pending = [];
  }
  output.push(...pending);
  return { content: output.join('\n'), removed };
}
