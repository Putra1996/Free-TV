export const EXAMPLE_SOURCES = [
  { name: 'RajaWebTV Free', url: 'http://rajawebtv.my.id/go/free', description: 'TV Indonesia, Live Event & Olahraga · Multi-source' },
  { name: 'TV Indonesia (IPTV-Org)', url: 'https://iptv-org.github.io/iptv/countries/id.m3u', description: 'Saluran TV publik Indonesia · M3U' },
  { name: 'TV Dokumenter & Berita', url: 'https://iptv-org.github.io/iptv/categories/documentary.m3u', description: 'Saluran dokumenter dunia · M3U' },
];

export const CATEGORY_ORDER = [
  'TV Indonesia',
  'Live Event',
  'Sepak Bola',
  'Olahraga Voli',
  'Badminton',
  'Olahraga',
  'Berita',
  'Film',
  'Hiburan',
  'Dokumenter',
  'Anak-anak',
  'Musik',
  'Religi',
  'Edukasi',
  'Dewasa',
];

export function stableId(value) {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const categoryAliases = {
  general: 'Hiburan', entertainment: 'Hiburan', hiburan: 'Hiburan', umum: 'Hiburan', variety: 'Hiburan',
  indonesia: 'TV Indonesia', 'tv indonesia': 'TV Indonesia', nasional: 'TV Indonesia', 'tv nasional': 'TV Indonesia',
  lokal: 'TV Indonesia', 'tv lokal': 'TV Indonesia', 'local tv': 'TV Indonesia', 'tv daerah': 'TV Indonesia', daerah: 'TV Indonesia',
  'indo tv': 'TV Indonesia', 'indonesia tv': 'TV Indonesia', 'saluran indonesia': 'TV Indonesia',
  'live event': 'Live Event', 'live events': 'Live Event', event: 'Live Event', events: 'Live Event',
  'special event': 'Live Event', ppv: 'Live Event', 'siaran langsung': 'Live Event', 'live match': 'Live Event',
  football: 'Sepak Bola', soccer: 'Sepak Bola', 'sepak bola': 'Sepak Bola', sepakbola: 'Sepak Bola', bola: 'Sepak Bola',
  volleyball: 'Olahraga Voli', voli: 'Olahraga Voli', 'olahraga voli': 'Olahraga Voli', 'bola voli': 'Olahraga Voli',
  badminton: 'Badminton', bulutangkis: 'Badminton', 'bulu tangkis': 'Badminton', bwf: 'Badminton',
  movies: 'Film', movie: 'Film', film: 'Film', cinema: 'Film', bioskop: 'Film', boxoffice: 'Film', 'box office': 'Film',
  sports: 'Olahraga', sport: 'Olahraga', olahraga: 'Olahraga', 'sport tv': 'Olahraga', motorsport: 'Olahraga',
  news: 'Berita', berita: 'Berita', informasi: 'Berita',
  documentary: 'Dokumenter', documentaries: 'Dokumenter', dokumenter: 'Dokumenter', knowledge: 'Dokumenter', science: 'Dokumenter',
  kids: 'Anak-anak', children: 'Anak-anak', animation: 'Anak-anak', kartun: 'Anak-anak', 'anak-anak': 'Anak-anak', anak: 'Anak-anak',
  music: 'Musik', musik: 'Musik',
  religious: 'Religi', religion: 'Religi', religi: 'Religi', islami: 'Religi', rohani: 'Religi',
  adult: 'Dewasa', xxx: 'Dewasa', '18+': 'Dewasa',
  education: 'Edukasi', edukasi: 'Edukasi', pendidikan: 'Edukasi', lifestyle: 'Hiburan',
};

const genericGroups = new Set([
  '', '-', 'undefined', 'unknown', 'uncategorized', 'other', 'others', 'lainnya', 'all', 'semua',
  'general', 'entertainment', 'hiburan', 'umum', 'tv', 'live', 'live tv', 'iptv', 'playlist',
  'sports', 'sport', 'olahraga', 'indonesia', 'nasional', 'tv indonesia', 'tv nasional', 'lokal', 'local',
  'live event', 'live events', 'event', 'events',
]);

export function inferCategory(name = '', group = '') {
  const cleaned = String(group || '').trim();
  const lowerGroup = cleaned.toLowerCase().replace(/\s+/g, ' ');
  const combined = `${name} ${cleaned}`;

  if (/playboy|sextreme|venus|\bxxx\b|\b18\+\b|adult(?! swim)/i.test(combined)) return 'Dewasa';

  // Specific sport disciplines & live events take priority even inside generic "Sports" / "Live" / "Indonesia" groups
  if (/live\s*events?|special\s*events?|\bppv\b|jadwal\s*live/i.test(lowerGroup)) {
    return 'Live Event';
  }
  if (/badminton|bulu\s?tangkis|\bbwf\b|all england|thomas cup|uber cup|sudirman cup|(indonesia|malaysia|japan|china|korea|denmark|french|all england|arctic|thailand|taipei|hong kong|singapore|india)\s+(open|masters)|world tour finals/i.test(combined)) {
    return 'Badminton';
  }
  if (/\bvoli\b|volley|proliga|livoli|\bvnl\b|\bfivb\b|\bkovo\b|red sparks|\bavc\b/i.test(combined)) {
    return 'Olahraga Voli';
  }
  if (/sepak\s?bola|\bfootball\b|\bsoccer\b|liga\s*[12]|bri liga|premier league|\bepl\b|champions league|\bucl\b|europa league|conference league|la\s?liga|serie a|bundesliga|ligue 1|eredivisie|copa america|\beuro 20\d\d\b|world cup|piala (dunia|presiden|asia|aff|indonesia)|timnas|\baff\b|\bafc\b|persib|persija|persebaya|arema|bali united|psm makassar|borneo fc|el clasico|fa cup|carabao cup|saudi pro league/i.test(combined)) {
    return 'Sepak Bola';
  }
  if (/live\s*event|special\s*event|\bppv\b|jadwal\s*live|matchday|kick\s?off|\bcourt\s*\d+\b|\bpitch\s*\d+\b|\bevent\s*\d+\b|\bvs\.?\b|\bversus\b/i.test(combined)) {
    return 'Live Event';
  }

  // Indonesian national & regional TV channels
  if (
    /^(indonesia|tv indonesia|nasional|tv nasional|lokal|tv lokal|local tv|tv daerah|daerah|indo tv|indonesia tv|saluran indonesia)$/i.test(lowerGroup) ||
    /\b(rcti|sctv|indosiar|trans\s?7|trans\s?tv|tvri|mdtv|net\.?\s?tv|net\s+hd|mnctv|mnc\s?tv|\bgtv\b|antv|tv\s?one|tvone|metro\s?tv|kompas\s?tv|inews|idx\s*channel|\bmoji\b|mentari\s?tv|\brtv\b|rajawali\s?tv|\bbtv\b|berita\s?satu|cnn\s+indonesia|cnbc\s+indonesia|garuda\s?tv|nusantara\s?tv|sinpo\s?tv|jak\s?tv|\bjtv\b|bali\s?tv|daai\s?tv|rodja\s?tv|tv\s?mu|mnc\s+news|sindonews|okezone\s?tv|jawapos\s?tv|bandung\s?tv|jogja\s?tv|surabaya\s?tv)\b/i.test(name) ||
    /\((vidio|denstv|detik|vision\+?|rcti\+?|transmedia|cubmu|useetv|indihome)\)/i.test(name)
  ) {
    return 'TV Indonesia';
  }

  // Preserve custom specific group names when not a generic/aliased group
  if (cleaned && !genericGroups.has(lowerGroup)) {
    if (categoryAliases[lowerGroup]) return categoryAliases[lowerGroup];
    // Map composite group names like "ID | BERITA", "VIP - MOVIES", "SPORT HD", etc.
    if (/indones|nasional|lokal/i.test(lowerGroup)) return 'TV Indonesia';
    if (/movie|film|cinema|bioskop/i.test(lowerGroup)) return 'Film';
    if (/kid|anak|cartoon|kartun|animasi/i.test(lowerGroup)) return 'Anak-anak';
    if (/docu|dokumenter|knowledge|pengetahuan|alam/i.test(lowerGroup)) return 'Dokumenter';
    if (/music|musik/i.test(lowerGroup)) return 'Musik';
    if (/relig|islam|rohan|dakwah|christian/i.test(lowerGroup)) return 'Religi';
    if (/edu|pendidikan/i.test(lowerGroup)) return 'Edukasi';
    if (/sport|olahraga|racing|fight/i.test(lowerGroup)) return 'Olahraga';
    return cleaned;
  }

  if (/espn|sport|golf|\bwin\b|\btyc\b|motogp|formula\s?1|\bf1\b|\bufc\b|\bmma\b|\bwwe\b|\bnba\b|tennis|wimbledon|\bbein\b|spotv|fubo|dazn|sky sports|tnt sports|astro supersport|\bssc\b/i.test(combined)) return 'Olahraga';
  if (/cartoon|disney|nick|baby|tooncast|discovery kids|\betc\b|boomerang|animax|spacetoon|ceria/i.test(name)) return 'Anak-anak';
  if (/cnn|noticia|24 horas|news|telesur|congreso|al jazeera|bbc|cna|euronews|bloomberg|france 24|\bdw\b|nhk/i.test(name)) return 'Berita';
  if (/national geographic|nat geo|discovery|animal planet|history|love nature|smithsonian|curiosity/i.test(name)) return 'Dokumenter';
  if (/hbo|cinema|cinecanal|de pelicula|golden|\bamc\b|\btcm\b|space|movies|universal (cinema|premiere)|dhe|celestial|thrill|hits movies|galaxy|cinemax|paramount/i.test(name)) return 'Film';
  if (/\bmtv\b|\bhtv\b|stingray|\bhei\b|la kalle|viax|prambors|musik/i.test(name)) return 'Musik';
  if (/cristov|enlace|esne|relig|quran|makkah|madinah|nabawi|ewtn|tv9 nusantara/i.test(name)) return 'Religi';
  if (categoryAliases[lowerGroup]) return categoryAliases[lowerGroup];
  return 'Hiburan';
}

function attributes(line) {
  const attrs = {};
  const pattern = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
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

function base64UrlToHex(input) {
  try {
    const padded = String(input).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = typeof Buffer !== 'undefined'
      ? Buffer.from(padded, 'base64')
      : Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
    return Array.from(binary, byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export function parseClearKeyValue(rawValue) {
  const value = String(rawValue || '').trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) {
    const valid = webUrl(value);
    return valid ? { type: 'clearkey', licenseServer: valid } : null;
  }
  if (value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value);
      const clearKeys = {};
      for (const item of parsed.keys || []) {
        const kid = /^[0-9a-f]{32}$/i.test(item?.kid) ? item.kid.toLowerCase() : base64UrlToHex(item?.kid || '');
        const key = /^[0-9a-f]{32}$/i.test(item?.k) ? item.k.toLowerCase() : base64UrlToHex(item?.k || '');
        if (kid && key) clearKeys[kid] = key;
      }
      return Object.keys(clearKeys).length ? { type: 'clearkey', clearKeys } : null;
    } catch {
      return null;
    }
  }
  const clearKeys = {};
  for (const pair of value.split(',')) {
    const [rawKid, rawKey] = pair.trim().split(':');
    if (!rawKid || !rawKey) continue;
    const kid = rawKid.trim().replace(/-/g, '').toLowerCase();
    const key = rawKey.trim().replace(/-/g, '').toLowerCase();
    if (/^[0-9a-f]{16,64}$/.test(kid) && /^[0-9a-f]{16,64}$/.test(key)) clearKeys[kid] = key;
  }
  return Object.keys(clearKeys).length ? { type: 'clearkey', clearKeys } : null;
}

function assignHeaderKey(headers, rawKey, rawValue) {
  const key = String(rawKey || '').trim().toLowerCase();
  const value = String(rawValue || '').trim();
  if (!value || value.length > 2048 || /[\r\n\0]/.test(value)) return;
  if (key === 'user-agent' || key === 'http-user-agent') headers['user-agent'] = value;
  else if (key === 'referer' || key === 'referrer' || key === 'http-referer' || key === 'http-referrer') headers.referer = value;
  else if (key === 'origin' || key === 'http-origin') headers.origin = value;
}

function parsePipeHeaders(inlineHeaders, headers) {
  if (!inlineHeaders) return;
  const segments = inlineHeaders.split(/&(?=[A-Za-z-]+=\S)|\|/);
  for (const segment of segments) {
    const eq = segment.indexOf('=');
    if (eq <= 0) continue;
    const rawKey = segment.slice(0, eq).trim();
    const rawVal = segment.slice(eq + 1).trim();
    let decoded = rawVal;
    try { decoded = decodeURIComponent(rawVal.replace(/\+/g, '%20')); } catch {}
    assignHeaderKey(headers, rawKey, decoded);
  }
}

export function extractRedirectUrl(input, baseUrl) {
  const text = String(input || '').replace(/^﻿/, '').trim();
  if (!text || /^#EXTM3U|^#EXTINF|^#KODIPROP/m.test(text)) return null;
  if (/^https?:\/\/\S+$/i.test(text)) return webUrl(text, baseUrl);
  const metaMatch = /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)["']/i.exec(text)
    || /<meta[^>]+content=["'][^"']*url=([^"'>\s]+)["'][^>]+http-equiv=["']?refresh["']?/i.exec(text);
  if (metaMatch?.[1]) return webUrl(metaMatch[1].replace(/&amp;/g, '&'), baseUrl);
  const jsMatch = /(?:window\.)?location(?:\.href|\.replace)?\s*(?:=|\()\s*["'](https?:\/\/[^"']+)["']/i.exec(text);
  if (jsMatch?.[1]) return webUrl(jsMatch[1], baseUrl);
  return null;
}

export function parseM3U(input, { baseUrl, title = 'Siaran langsung', maxChannels = 15000 } = {}) {
  const text = String(input).replace(/^﻿/, '').trim();
  if (!text) {
    throw new Error('Sumber ini bukan playlist M3U/M3U8 yang valid. Pastikan URL mengarah ke file playlist, bukan halaman web.');
  }
  if (/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(text)) {
    if (!baseUrl) throw new Error('Ini adalah manifest siaran MPEG-DASH. Tambahkan URL aslinya agar segmen video dapat ditemukan.');
    return {
      channels: [{ id: `ch-${stableId(baseUrl)}`, name: title, url: baseUrl, logo: '', tvgId: '', category: inferCategory(title), group: '', quality: '', headers: {}, streamKind: 'dash', drm: null, number: 1 }],
      skipped: 0, isStream: true,
    };
  }
  if (/^\s*</.test(text) || !/^#EXTM3U|^#EXTINF|^#KODIPROP|^#EXTVLCOPT|^#EXTGRP/m.test(text)) {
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
  let streamKind = '';
  let drm = null;
  let skipped = 0;

  const resetEntry = () => {
    info = null;
    group = '';
    headers = {};
    streamKind = '';
    drm = null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const [meta, name] = splitInfo(line);
      info = { ...attributes(meta), name };
      assignHeaderKey(headers, 'user-agent', info['http-user-agent'] || info['user-agent'] || '');
      assignHeaderKey(headers, 'referer', info['http-referrer'] || info['http-referer'] || info.referer || '');
      assignHeaderKey(headers, 'origin', info['http-origin'] || info.origin || '');
      continue;
    }
    if (line.startsWith('#EXTGRP:')) { group = line.slice(8).trim(); continue; }
    if (line.startsWith('#EXTVLCOPT:')) {
      const option = line.slice(11);
      const index = option.indexOf('=');
      if (index > 0) assignHeaderKey(headers, option.slice(0, index), option.slice(index + 1));
      continue;
    }
    if (line.startsWith('#EXTHTTP:')) {
      try {
        const parsedHeaders = JSON.parse(line.slice(9).trim());
        if (parsedHeaders && typeof parsedHeaders === 'object') {
          for (const [k, v] of Object.entries(parsedHeaders)) assignHeaderKey(headers, k, v);
        }
      } catch {}
      continue;
    }
    if (line.startsWith('#KODIPROP:')) {
      const prop = line.slice(10);
      const index = prop.indexOf('=');
      if (index > 0) {
        const key = prop.slice(0, index).trim().toLowerCase();
        const value = prop.slice(index + 1).trim();
        if (key.endsWith('manifest_type') && /mpd|dash/i.test(value)) streamKind = 'dash';
        else if (key.endsWith('manifest_type') && /hls/i.test(value)) streamKind = 'hls';
        else if (key.endsWith('license_key')) {
          const parsedDrm = parseClearKeyValue(value);
          if (parsedDrm) drm = { ...(drm || {}), ...parsedDrm };
        } else if (key.endsWith('stream_headers') || key.endsWith('manifest_headers')) {
          parsePipeHeaders(value, headers);
        }
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    const pipeIndex = line.indexOf('|');
    const rawUrl = pipeIndex >= 0 ? line.slice(0, pipeIndex) : line;
    const inlineHeaders = pipeIndex >= 0 ? line.slice(pipeIndex + 1) : '';
    const url = webUrl(rawUrl.trim(), baseUrl);
    if (!url) { skipped++; resetEntry(); continue; }
    if (inlineHeaders) parsePipeHeaders(inlineHeaders, headers);
    if (seen.has(url)) { resetEntry(); continue; }
    seen.add(url);

    const name = info?.name || info?.['tvg-name'] || `Channel ${channels.length + 1}`;
    const channelGroup = info?.['group-title'] || group;
    const quality = /\b(4K|UHD|2160p)\b/i.test(name) ? '4K' : /\b(FHD|1080p)\b/i.test(name) ? 'FHD' : /HD\b|720p/i.test(name) ? 'HD' : /\bSD\b|480p/i.test(name) ? 'SD' : '';
    const detectedKind = streamKind || (/\.mpd(?:\?|$)/i.test(url) ? 'dash' : '');
    const entry = {
      id: `ch-${stableId(url)}`,
      name: name.trim().slice(0, 200),
      url,
      logo: webUrl(info?.['tvg-logo'] || '', baseUrl) && info?.['tvg-logo'] ? webUrl(info['tvg-logo'], baseUrl) : '',
      tvgId: info?.['tvg-id'] || '',
      group: channelGroup || '',
      category: inferCategory(name, channelGroup),
      quality,
      headers: { ...headers },
      number: channels.length + 1,
    };
    if (detectedKind) entry.streamKind = detectedKind;
    if (drm) entry.drm = drm;
    channels.push(entry);
    resetEntry();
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
