import { canonicalChannelBaseKey, channelRegion, hasReliablePlaylistEventWindow, isQuarantinedStreamUrl } from './playlist.mjs';

export const GUIDE_URL = 'https://raw.githubusercontent.com/AqFad2811/epg/main/indonesia.xml';
export const GUIDE_SOURCE_NAME = 'AqFad Indonesia XMLTV';
export const GUIDE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const GUIDE_MAX_BYTES = 6 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

function asText(value) {
  const items = Array.isArray(value) ? value : [value];
  const chosen = items.find(item => item && typeof item === 'object' && /^id(?:-|$)/i.test(String(item['@_lang'] || ''))) ?? items[0];
  if (chosen === undefined || chosen === null) return '';
  return String(typeof chosen === 'object' ? (chosen['#text'] || '') : chosen).replace(/\s+/g, ' ').trim();
}

// XMLTV without an explicit offset is ambiguous for an international catalog.
// Reject invalid dates instead of letting Date.UTC silently roll them over.
export function parseXmltvTime(value = '') {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*(Z|[+-]\d{4})$/i.exec(String(value).trim());
  if (!match) return null;
  const [, y, m, d, h, min, s, zone] = match;
  const year = Number(y), month = Number(m), day = Number(d), hour = Number(h), minute = Number(min), second = Number(s);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(local);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  let offset = 0;
  if (zone.toUpperCase() !== 'Z') {
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMinutes = Number(zone.slice(3, 5));
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0)) return null;
    offset = (offsetHours * 60 + offsetMinutes) * (zone[0] === '-' ? -1 : 1);
  }
  return local - offset * 60 * 1000;
}

function normalizedLabel(value = '') {
  return String(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function isPlaceholder(title, displayName) {
  const clean = String(title || '').trim();
  if (!clean || normalizedLabel(clean) === normalizedLabel(displayName)) return true;
  return /^(?:jadwal\s*(?:belum|tidak)\s*(?:tersedia|ada)|no\s*(?:programme|program|schedule|information)(?:\s*(?:available|data))?|informasi\s*(?:belum|tidak)\s*tersedia|not\s*available|tba|tbd|unknown|coming\s*soon|off\s*air|program\s*(?:tv|acara)?\s*(?:belum\s*tersedia)?|siaran\s*(?:langsung|tv))\s*[.!…-]*$/i.test(clean);
}

export async function parseXmltvGuide(text, { now = Date.now() } = {}) {
  if (typeof text !== 'string' || text.length > GUIDE_MAX_BYTES || !/<tv(?:\s|>)/i.test(text) || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('Panduan XMLTV tidak valid atau terlalu besar.');
  // XML parsing is only needed after a successful guide download; keep it out
  // of the initial app bundle for low-memory TVs and slower connections.
  const { XMLParser, XMLValidator } = await import('fast-xml-parser');
  if (XMLValidator.validate(text) !== true) throw new Error('Panduan XMLTV tidak valid.');
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
    trimValues: true,
    isArray: name => ['channel', 'programme', 'display-name', 'title', 'sub-title', 'desc', 'category'].includes(name),
  });
  const root = parser.parse(text)?.tv;
  if (!root || !Array.isArray(root.channel) || !Array.isArray(root.programme)) throw new Error('Panduan XMLTV tidak memiliki daftar saluran atau acara.');
  const channels = new Map();
  const names = new Map();
  const idByLower = new Map();
  for (const item of root.channel.slice(0, 5000)) {
    const id = String(item?.['@_id'] || '').trim().slice(0, 180);
    const displayName = asText(item?.['display-name']).slice(0, 180);
    const key = canonicalChannelBaseKey(displayName);
    if (!id || !key || channels.has(id)) continue;
    channels.set(id, { id, displayName, key });
    idByLower.set(id.toLowerCase(), id);
    const ids = names.get(key) || [];
    ids.push(id);
    names.set(key, ids);
  }
  const programmes = new Map();
  let earliestStart = Infinity;
  let latestEnd = -Infinity;
  for (const entry of root.programme.slice(0, 100000)) {
    const channelId = String(entry?.['@_channel'] || '').trim();
    const station = channels.get(channelId);
    if (!station) continue;
    const start = parseXmltvTime(entry['@_start']);
    const end = parseXmltvTime(entry['@_stop']);
    const title = asText(entry.title).slice(0, 300);
    if (start === null || end === null || end <= start || end - start > DAY_MS || isPlaceholder(title, station.displayName)) continue;
    // Ignore wildly dated outliers; they cannot make an expired guide look fresh.
    if (start > now + 31 * DAY_MS) continue;
    earliestStart = Math.min(earliestStart, start);
    latestEnd = Math.max(latestEnd, end);
    // Only keep current/upcoming data in memory. The coverage bounds above are
    // kept separately so an old but otherwise valid guide can be marked stale.
    if (end <= now || start > now + GUIDE_WINDOW_MS) continue;
    const list = programmes.get(channelId) || [];
    if (list.length >= 1000) continue;
    const subtitle = asText(entry['sub-title']).slice(0, 300);
    const description = asText(entry.desc).slice(0, 1000);
    const categories = (entry.category || []).map(asText).filter(Boolean).slice(0, 8);
    list.push({ title, subtitle, description, categories, start, end, sourceName: GUIDE_SOURCE_NAME, sourceUrl: GUIDE_URL });
    programmes.set(channelId, list);
  }
  for (const list of programmes.values()) list.sort((a, b) => a.start - b.start || a.end - b.end);
  return {
    channels, names, idByLower, programmes,
    earliestStart: Number.isFinite(earliestStart) ? earliestStart : null,
    latestEnd: Number.isFinite(latestEnd) ? latestEnd : null,
  };
}

function isDomain(host, domain) { return host === domain || host.endsWith(`.${domain}`); }

// These are Indonesia-targeted broadcasters/providers, not a promise that a
// stream actually works. A generic matching name or tvg-id is not sufficient.
function isIndonesiaGuideProvider(rawUrl) {
  let host;
  try { host = new URL(rawUrl).hostname.toLowerCase(); } catch { return false; }
  return [
    'astatv.karaa.web.id', 'oxygen.id', 'dens.tv', 'tvri.go.id',
    'cnnindonesia.com', 'cnbcindonesia.com', 'detik.com', 'rctiplus.id',
    'visionplus.id', 'useetv.com', 'vidio.com', 'vidiocdn.com',
    'metrotvnews.com', 'medcom.id', 'kompas.tv', 'i-news.tv',
  ].some(domain => isDomain(host, domain));
}

export function guideChannelId(channel, guide) {
  if (!channel || !guide || channel.identityConflict || isQuarantinedStreamUrl(channel.url) || !isIndonesiaGuideProvider(channel.url)) return null;
  const region = channelRegion(channel);
  if (region && region !== 'id') return null;
  const key = canonicalChannelBaseKey(channel.name);
  const candidates = guide.names.get(key) || [];
  // Name and region must agree even when an XMLTV ID is present. A channel ID
  // copied from the wrong territory cannot assign that territory's schedule.
  if (candidates.length !== 1) return null;
  const candidate = candidates[0];
  const declared = String(channel.tvgId || '').trim().toLowerCase().replace(/@(?:hd|sd|fhd|4k)$/i, '');
  const declaredId = guide.idByLower.get(declared);
  if (declaredId && declaredId !== candidate) return null;
  return candidate;
}

export function programmeStatus(programme, now = Date.now()) {
  if (!programme || !Number.isFinite(programme.start) || !Number.isFinite(programme.end) || programme.end <= now) return 'expired';
  return programme.start <= now ? 'current' : 'upcoming';
}

export function programmesForChannel(channel, guide, now = Date.now()) {
  const id = guideChannelId(channel, guide);
  const result = id ? (guide.programmes.get(id) || []).filter(item => item.end > now && item.start <= now + GUIDE_WINDOW_MS) : [];
  if (hasReliablePlaylistEventWindow(channel, now)) {
    const start = Number(channel.eventStart) * 1000;
    if (start <= now + GUIDE_WINDOW_MS) {
      const title = String(channel.name || '').replace(/\s*\((?:server|backup|cadangan)\s*\d+\)\s*$/i, '').trim();
      result.push({
        title, subtitle: '', description: String(channel.group || '').slice(0, 300), categories: [],
        start, end: Number(channel.eventEnd) * 1000,
        sourceName: channel.sourceName ? `Playlist ${channel.sourceName}` : 'Playlist', sourceUrl: '',
      });
    }
  }
  return result.sort((a, b) => a.start - b.start || a.end - b.end);
}

const TEAM_ALIASES = {
  idn: 'indonesia timnas', jpn: 'japan jepang', mys: 'malaysia',
  rma: 'real madrid', bar: 'barcelona barca', atm: 'atletico madrid',
  rso: 'real sociedad', mun: 'manchester united', mci: 'manchester city',
  liv: 'liverpool', ars: 'arsenal', che: 'chelsea', tot: 'tottenham',
  psg: 'paris saint germain', bay: 'bayern munich', int: 'inter milan',
};

export function normalizeProgrammeSearch(value = '') {
  return String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(?:liga\s+inggris|epl)\b/g, 'premier league')
    .replace(/\b(?:la\s+liga|liga\s+spanyol)\b/g, 'laliga')
    .replace(/\b(?:liga\s+champions?|ucl)\b/g, 'champions league')
    .replace(/\b(?:versus|v\.)\b/g, 'vs')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export function programmeMatchesQuery(programme, query) {
  const words = normalizeProgrammeSearch(query).split(' ').filter(Boolean);
  if (!words.length) return false;
  let text = [programme.title, programme.subtitle, programme.description, ...(programme.categories || [])].filter(Boolean).join(' ');
  // Expand known three-letter team codes only in a matchup, not arbitrary prose.
  if (/\b(?:vs\.?|versus|v\.)\b/i.test(text)) {
    text += ' ' + (normalizeProgrammeSearch(text).split(' ').map(word => TEAM_ALIASES[word] || '').filter(Boolean).join(' '));
  }
  const tokens = normalizeProgrammeSearch(text).split(' ');
  return words.every(word => {
    if (tokens.some(token => token.includes(word))) return true;
    const aliases = TEAM_ALIASES[word];
    if (!aliases) return false;
    // Some aliases are multi-word team names; Japanese/Indonesian names have
    // common language variants that are alternatives rather than extra words.
    if (word === 'jpn') return tokens.some(token => token.includes('japan') || token.includes('jepang'));
    if (word === 'idn') return tokens.some(token => token.includes('indonesia') || token.includes('timnas'));
    if (word === 'bar') return tokens.some(token => token.includes('barcelona') || token.includes('barca'));
    return aliases.split(' ').every(alias => tokens.some(token => token.includes(alias)));
  });
}

export function formatProgrammeWindow(programme) {
  const date = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });
  const time = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' });
  const start = date.format(programme.start);
  const end = date.format(programme.end);
  const startTime = time.format(programme.start).replaceAll('.', ':');
  const endTime = time.format(programme.end).replaceAll('.', ':');
  return `${start} · ${startTime}–${start === end ? '' : `${end} `}${endTime} WIB`;
}
