export const EXAMPLE_SOURCES = [
  { name: 'TV Indonesia (IPTV-Org)', url: 'https://iptv-org.github.io/iptv/countries/id.m3u', description: 'Saluran TV publik Indonesia · M3U' },
  { name: 'TV Dokumenter & Berita', url: 'https://iptv-org.github.io/iptv/categories/documentary.m3u', description: 'Saluran dokumenter dunia · M3U' },
  { name: 'Tivora Playlist', url: 'https://aspaltvpasti.top/tivora/get.php', description: 'Playlist contoh · URL PHP' },
];

export function stableId(value) {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const categoryAliases = {
  general: 'Hiburan', entertainment: 'Hiburan', hiburan: 'Hiburan',
  movies: 'Film', movie: 'Film', film: 'Film', cinema: 'Film',
  sports: 'Olahraga', sport: 'Olahraga', olahraga: 'Olahraga',
  news: 'Berita', berita: 'Berita', documentary: 'Dokumenter', documentaries: 'Dokumenter',
  dokumenter: 'Dokumenter', kids: 'Anak-anak', children: 'Anak-anak',
  animation: 'Anak-anak', music: 'Musik', musik: 'Musik', religious: 'Religi',
  religion: 'Religi', adult: 'Dewasa', xxx: 'Dewasa', education: 'Edukasi',
};

export function inferCategory(name, group = '') {
  const cleaned = group.trim();
  if (cleaned && !['-', 'undefined', 'unknown', 'uncategorized', 'other', ''].includes(cleaned.toLowerCase())) {
    return categoryAliases[cleaned.toLowerCase()] || cleaned;
  }
  if (/playboy|sextreme|venus|\bxxx\b|adult(?! swim)/i.test(name)) return 'Dewasa';
  if (/espn|sport|golf|\bwin\b|\btyc\b|\bucl\b/i.test(name)) return 'Olahraga';
  if (/cartoon|disney|nick|baby|tooncast|discovery kids|\betc\b/i.test(name)) return 'Anak-anak';
  if (/cnn|noticia|24 horas|news|telesur|congreso/i.test(name)) return 'Berita';
  if (/national geographic|nat geo|discovery|animal planet|history|love nature/i.test(name)) return 'Dokumenter';
  if (/hbo|cinema|cinecanal|de pelicula|golden|\bamc\b|\btcm\b|space|movies|universal (cinema|premiere)|dhe/i.test(name)) return 'Film';
  if (/\bmtv\b|\bhtv\b|stingray|\bhei\b|la kalle|viax/i.test(name)) return 'Musik';
  if (/cristov|enlace|esne|relig/i.test(name)) return 'Religi';
  return 'Hiburan';
}

function attributes(line) {
  const attrs = {};
  const pattern = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
  for (const match of line.matchAll(pattern)) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4];
  }
  return attrs;
}

function splitInfo(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if ((char === '"' || char === "'") && (!quote || quote === char)) quote = quote ? null : char;
    if (char === ',' && !quote) return [line.slice(0, i), line.slice(i + 1).trim()];
  }
  return [line, ''];
}

function webUrl(value, baseUrl) {
  try {
    const url = new URL(value, baseUrl || undefined);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function parseM3U(input, { baseUrl, title = 'Siaran langsung', maxChannels = 15000 } = {}) {
  const text = String(input).replace(/^﻿/, '').trim();
  if (!text || /^\s*</.test(text) || !/^#EXTM3U|^#EXTINF/m.test(text)) {
    throw new Error('Sumber ini bukan playlist M3U/M3U8 yang valid. Pastikan URL mengarah ke file playlist, bukan halaman web.');
  }
  if (/^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|VERSION|MEDIA):/m.test(text)) {
    if (!baseUrl) throw new Error('Ini adalah manifest siaran HLS. Tambahkan URL aslinya agar segmen video dapat ditemukan.');
    return {
      channels: [{ id: `ch-${stableId(baseUrl)}`, name: title, url: baseUrl, logo: '', tvgId: '', category: inferCategory(title), group: '', quality: '', headers: {}, number: 1 }],
      skipped: 0, isStream: true,
    };
  }

  const channels = [];
  const seen = new Set();
  let info = null;
  let group = '';
  let headers = {};
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const [meta, name] = splitInfo(line);
      info = { ...attributes(meta), name };
      group = '';
      headers = {};
      if (info['http-user-agent']) headers['user-agent'] = info['http-user-agent'];
      if (info['http-referrer']) headers.referer = info['http-referrer'];
      continue;
    }
    if (line.startsWith('#EXTGRP:')) { group = line.slice(8).trim(); continue; }
    if (line.startsWith('#EXTVLCOPT:')) {
      const option = line.slice(11);
      const index = option.indexOf('=');
      const key = option.slice(0, index).trim().toLowerCase();
      const value = option.slice(index + 1).trim();
      if (index > 0 && key === 'http-user-agent') headers['user-agent'] = value;
      if (index > 0 && ['http-referrer', 'http-referer'].includes(key)) headers.referer = value;
      continue;
    }
    if (line.startsWith('#')) continue;
    const [rawUrl, inlineHeaders] = line.split('|', 2);
    const url = webUrl(rawUrl.trim(), baseUrl);
    if (!url) { skipped++; info = null; headers = {}; group = ''; continue; }
    if (inlineHeaders) {
      for (const [key, value] of new URLSearchParams(inlineHeaders)) {
        if (key.toLowerCase() === 'user-agent') headers['user-agent'] = value;
        if (['referer', 'referrer'].includes(key.toLowerCase())) headers.referer = value;
      }
    }
    if (seen.has(url)) { info = null; headers = {}; group = ''; continue; }
    seen.add(url);
    const name = info?.name || info?.['tvg-name'] || `Channel ${channels.length + 1}`;
    const channelGroup = info?.['group-title'] || group;
    const quality = /\b(4K|UHD|2160p)\b/i.test(name) ? '4K' : /\b(FHD|1080p)\b/i.test(name) ? 'FHD' : /HD\b|720p/i.test(name) ? 'HD' : /\bSD\b|480p/i.test(name) ? 'SD' : '';
    channels.push({
      id: `ch-${stableId(url)}`, name: name.trim().slice(0, 200), url,
      logo: webUrl(info?.['tvg-logo'] || '', baseUrl) && info?.['tvg-logo'] ? webUrl(info['tvg-logo'], baseUrl) : '',
      tvgId: info?.['tvg-id'] || '', group: channelGroup || '',
      category: inferCategory(name, channelGroup), quality, headers: { ...headers }, number: channels.length + 1,
    });
    info = null;
    headers = {};
    group = '';
    if (channels.length >= maxChannels) break;
  }
  if (!channels.length) throw new Error('Tidak ada channel HTTP/HTTPS yang dapat dibaca dari playlist ini.');
  return { channels, skipped, isStream: false };
}

export function redactSource(value) {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}${url.search ? '?••••' : ''}`;
  } catch { return value; }
}
