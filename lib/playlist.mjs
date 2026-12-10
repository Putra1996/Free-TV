import { BUNDLED_IDENTITY_CONFLICTS } from './catalog-conflicts.mjs';
import { isKnownMisleadingStreamUrl } from './known-misleading-streams.mjs';
import { isTentativeListingInRange, sameLiveEventBroadcast } from './live-events.mjs';

export { isKnownMisleadingStreamUrl };

const MIRROR_BASE = 'https://putra1996.github.io/Free-TV/public/katalog';

// This is a separate, changing community playlist, not the bundled Bone TV
// snapshot and not a claim that the two applications use the same stream.
export const COMMUNITY_EVENT_SOURCE = Object.freeze({
  name: 'Acara komunitas · Xoilac',
  url: 'https://raw.githubusercontent.com/bang-joe/autoupdate/main/xoilac.m3u',
});

// RBTV Jogja (Yogyakarta) sebagai sumber acara komunitas tambahan untuk
// Live Event. Sumber ini diambil langsung, tanpa klaim bahwa RBTV menggunakan
// stream yang sama dengan Xoilac atau Bone TV.
export const RBTV_EVENT_SOURCE = Object.freeze({
  name: 'Acara komunitas · RBTV Jogja',
  url: 'https://official.rbtvjogja.tv/live/mychannel.m3u8',
});

export const EXAMPLE_SOURCES = [
  { name: 'Nusantara TV Utama', slug: 'utama', repoTag: 'Nusantara', url: `${MIRROR_BASE}/utama.m3u`, description: 'TV Nasional, Daerah, Olahraga & Hiburan · Multi-source' },
  { name: 'Koleksi Bone TV · Live Event & Sport', slug: 'bonetv', repoTag: 'Bone TV', url: `${MIRROR_BASE}/bonetv.m3u`, description: 'Semua Playlist Bone TV · Live Event, Jadwal Pertandingan, Sepak Bola & Sports Dunia' },
  { name: 'Koleksi Geulis TV · Semua Kanal & Event', slug: 'geulistv', repoTag: 'Geulis TV', url: `${MIRROR_BASE}/geulistv.m3u`, description: 'Semua Playlist Geulis TV · Special Event, 365 Live, Nasional, Film, Hiburan & Sports' },
  { name: 'Koleksi Goblog TV · Semua Kanal & Live', slug: 'goblogtv', repoTag: 'Goblog TV', url: `${MIRROR_BASE}/goblogtv.m3u`, description: 'Semua Playlist Goblog TV · Live EPL/UCL/Serie A, Liga 1, Nasional, Daerah & Dunia' },
  { name: 'Saluran Pilihan HD', slug: 'nusantara', repoTag: 'Pilihan HD', url: `${MIRROR_BASE}/nusantara.m3u`, description: 'TV Nasional HD, Hiburan & Olahraga · Multi-source' },
  { name: 'TV Daerah & Religi', slug: 'daerah', repoTag: 'TV Daerah', url: `${MIRROR_BASE}/daerah.m3u`, description: 'TV Nasional, TV Daerah & Religi Indonesia' },
  { name: 'Hiburan & Film Keluarga', slug: 'hiburan', repoTag: 'Hiburan', url: `${MIRROR_BASE}/hiburan.m3u`, description: 'Hiburan, Film, Musik & TV Indonesia' },
  { name: 'Aksi & Olahraga HD', slug: 'olahraga', repoTag: 'Olahraga HD', url: `${MIRROR_BASE}/olahraga.m3u`, description: 'Live Event, Sepak Bola & Sports HD' },
  { name: 'Berita & Siaran Publik', slug: 'berita', repoTag: 'Berita', url: `${MIRROR_BASE}/berita.m3u`, description: 'TV Indonesia, Berita & Live Olahraga' },
  { name: 'TV Indonesia Publik', slug: 'publik', repoTag: 'TV Publik', url: `${MIRROR_BASE}/publik.m3u`, description: 'Saluran TV publik Indonesia · M3U' },
  { name: 'TV Dokumenter & Dunia', slug: 'dokumenter', repoTag: 'Dokumenter', url: `${MIRROR_BASE}/dokumenter.m3u`, description: 'Saluran dokumenter dunia · M3U' },
];

const TRUSTED_INDONESIAN_OTT_HOSTS = new Set([
  'astatv.karaa.web.id',
]);

export const UNSAFE_STATIC_HOST_RE = /^(?!astatv\.karaa\.web\.id$)(?:(?:^|\.)(?:indihometv\.com|transvision\.co\.id|mncvision\.id|rutube\.ru|bozztv\.com|juraganstreaming\.com|rinjanitv\.cloud|logicahost\.com\.br|formaturamaxi\.com\.br|kinxie\.com|serv00\.net|dpdns\.org|utako\.moe|dropbox\.com|dropboxusercontent\.com|uplink\.kz|skygo\.mn|antik\.sk|hexat\.com|xtgem\.com|co\.com|xyz|cfd|vip|top|shop|dad|s\.gy|short\.gy|workers\.dev|pages\.dev|my\.id|biz\.id|web\.id|site|cc|jmp2\.uk|ibb\.co|iili\.io|imgur\.com|postimg\.cc|renderforestsites\.com|mov3\.co|anixa\.tv|pishow\.tv|live|link|app|online|fun|to|ru|ir|su)$|^gist\.githubusercontent\.com$|^cors-proxy\.|[a-f0-9]{24,}\.)/i;

export function isCleanStaticStreamUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;
    if (TRUSTED_INDONESIAN_OTT_HOSTS.has(host)) return true;
    if (UNSAFE_STATIC_HOST_RE.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

const KNOWN_MIRROR_SLUGS = new Set([
  'utama',
  'geulistv',
  'bonetv',
  'goblogtv',
  'nusantara',
  'daerah',
  'hiburan',
  'olahraga',
  'berita',
  'publik',
  'dokumenter',
]);

const LEGACY_SLUG_MAP = new Map([
  ['indihometv', 'utama'],
  ['aspaltv-tivora', 'nusantara'],
  ['hexat-tv', 'daerah'],
  ['akamaized-hexat', 'daerah'],
  ['mangasep', 'hiburan'],
  ['hometv-plus', 'olahraga'],
  ['rajawebtv', 'berita'],
  ['iptv-org-id', 'publik'],
  ['iptv-org-doc', 'dokumenter'],
]);

// Compact FNV-1a hashes of known external OTT Navigator host/path pairs -> local mirror slug
const EXTERNAL_MIRROR_HASHES = new Map([
  ['1cyjrww', 'utama'],
  ['1xzi2c3', 'nusantara'],
  ['1ie3sue', 'nusantara'],
  ['ypol8x', 'daerah'],
  ['7lfnjl', 'hiburan'],
  ['1vdf4do', 'hiburan'],
  ['185jhs2', 'olahraga'],
  ['16ccx0q', 'olahraga'],
  ['1rpnwma', 'berita'],
  ['1eha4so', 'berita'],
  ['vvp3eo', 'publik'],
  ['1xoz0r0', 'dokumenter'],
]);

function canonicalizeSourceUrl(rawUrl) {
  try {
    const u = new URL(sanitizePlaylistUrlInput(rawUrl));
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.protocol}//${u.hostname.toLowerCase()}${u.port ? `:${u.port}` : ''}${pathname}${u.search}`;
  } catch {
    return '';
  }
}

export function isCommunityEventSource(rawUrl) {
  try {
    const target = new URL(sanitizePlaylistUrlInput(rawUrl));
    const check = (source) => {
      const s = new URL(source.url);
      return target.protocol === s.protocol
        && target.hostname.toLowerCase() === s.hostname.toLowerCase()
        && !target.port && !target.username && !target.password
        && target.pathname === s.pathname;
    };
    return check(COMMUNITY_EVENT_SOURCE) || check(RBTV_EVENT_SOURCE);
  } catch { return false; }
}

export function findMirroredPlaylistSlug(rawUrl) {
  const target = canonicalizeSourceUrl(rawUrl);
  if (!target) return null;
  // A dated event feed must never be substituted with the old static Bone TV
  // mirror, including during stored-source migration or after a fetch error.
  if (isCommunityEventSource(target)) return null;
  for (const source of EXAMPLE_SOURCES) {
    if (source.slug && KNOWN_MIRROR_SLUGS.has(source.slug) && canonicalizeSourceUrl(source.url) === target) {
      return source.slug;
    }
  }
  try {
    const parsed = new URL(target);
    const directSlugMatch = /\/(?:katalog|playlists)\/([a-z0-9-]+)\.m3u$/i.exec(parsed.pathname);
    if (directSlugMatch?.[1]) {
      const rawSlug = directSlugMatch[1].toLowerCase();
      const mapped = LEGACY_SLUG_MAP.get(rawSlug) || rawSlug;
      if (KNOWN_MIRROR_SLUGS.has(mapped)) return mapped;
    }
    if (/^\/apistech\/project\/(?:raw\/)?(?:refs\/heads\/)?main\/indihometv\.m3u$/i.test(parsed.pathname)) {
      return 'utama';
    }
    const host = parsed.hostname.toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (
      (host === 'tvg.short.gy' && cleanPath === '/geulistv')
      || /\/(?:clasherstore\/trrertv|zuf1\/faraga|afdigitaltv\/channel|denden79den\/channel-tv|donzcompindonesia\/donztelevision)(?:\/|$)/i.test(cleanPath)
      || /\/geulis(?:tv|_channels)/i.test(cleanPath)
    ) {
      return 'geulistv';
    }
    if (
      /\/(?:bang-joe\/(?:playlist-campuran|autoupdate|update|pl-m3u8|vision-|tvchannel-m3u)|abdillahbaihaqi04-art\/bonetv|iwanfalstv\/nyetlu|srhady\/axsports|heriyadi07\/iptv)(?:\/|$)/i.test(cleanPath)
      || (host.includes('githubusercontent.com') && /\/bonetv(?:new)?(?:\.m3u8?)?$/i.test(cleanPath))
    ) {
      return 'bonetv';
    }
    if (
      /\/(?:punk601net\/(?:teschannel|iptv-lsm)|pemudanegri\/iptv-indonesia|yositapjani\/iptv-indonesia|windozalmi\/playlist_iptv_pribadi|nonton2020dirumah-gif\/indoiptv|samleong123\/rtm-live)(?:\/|$)/i.test(cleanPath)
      || /\/goblogtv(?:\.m3u8?)?$/i.test(cleanPath)
    ) {
      return 'goblogtv';
    }
    const fullHash = stableId(`${host}${cleanPath}`);
    if (EXTERNAL_MIRROR_HASHES.has(fullHash)) return EXTERNAL_MIRROR_HASHES.get(fullHash);
    const hostHash = stableId(host);
    if (EXTERNAL_MIRROR_HASHES.has(hostHash)) return EXTERNAL_MIRROR_HASHES.get(hostHash);
  } catch {}
  return null;
}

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
  'TV Internasional',
  'Dewasa',
];

const stableIdCache = new Map();
export function stableId(value) {
  const text = String(value);
  return memoValue(stableIdCache, text, () => {
    let hash = 2166136261;
    for (const char of text) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  });
}

const categoryAliases = {
  general: 'Hiburan', entertainment: 'Hiburan', hiburan: 'Hiburan', umum: 'Hiburan', variety: 'Hiburan',
  lifestyle: 'Hiburan', series: 'Hiburan', drama: 'Hiburan', comedy: 'Hiburan', family: 'Hiburan',
  cooking: 'Hiburan', culture: 'Hiburan', 'culture;lifestyle': 'Hiburan', suplemen: 'Hiburan',
  'entertainment & lifestyle': 'Hiburan', 'vision+': 'Hiburan', vision: 'Hiburan',
  'tv hiburan': 'Hiburan', 'tv lifestyle': 'Hiburan', shop: 'Hiburan', shopping: 'Hiburan',
  indonesia: 'TV Indonesia', 'tv indonesia': 'TV Indonesia', nasional: 'TV Indonesia', 'tv nasional': 'TV Indonesia',
  lokal: 'TV Indonesia', 'tv lokal': 'TV Indonesia', 'local tv': 'TV Indonesia', 'local channels': 'TV Indonesia',
  'local channel': 'TV Indonesia', 'tv daerah': 'TV Indonesia', daerah: 'TV Indonesia', nusantara: 'TV Indonesia',
  publik: 'TV Indonesia', legislative: 'TV Indonesia', legislatif: 'TV Indonesia', tvri: 'TV Indonesia', 'tvri group': 'TV Indonesia',
  'indo tv': 'TV Indonesia', 'indonesia tv': 'TV Indonesia', 'saluran indonesia': 'TV Indonesia',
  'pl itz reiza': 'TV Indonesia', 'cctv cirebon': 'TV Indonesia', 'cctv yogyakarta': 'TV Indonesia', 'nasional digital': 'TV Indonesia',
  'live event': 'Live Event', 'live events': 'Live Event', event: 'Live Event', events: 'Live Event',
  'special event': 'Live Event', ppv: 'Live Event', 'siaran langsung': 'Live Event', 'live match': 'Live Event',
  football: 'Sepak Bola', soccer: 'Sepak Bola', 'sepak bola': 'Sepak Bola', sepakbola: 'Sepak Bola', bola: 'Sepak Bola',
  'worldcup 2026': 'Sepak Bola', 'world cup 2026': 'Sepak Bola', 'world cup': 'Sepak Bola',
  'liga italia': 'Sepak Bola', 'liga inggris': 'Sepak Bola', 'liga spanyol': 'Sepak Bola', 'liga jerman': 'Sepak Bola', 'liga prancis': 'Sepak Bola', 'liga indonesia': 'Sepak Bola',
  volleyball: 'Olahraga Voli', voli: 'Olahraga Voli', 'olahraga voli': 'Olahraga Voli', 'bola voli': 'Olahraga Voli',
  badminton: 'Badminton', bulutangkis: 'Badminton', 'bulu tangkis': 'Badminton', bwf: 'Badminton',
  movies: 'Film', movie: 'Film', film: 'Film', cinema: 'Film', bioskop: 'Film', boxoffice: 'Film', 'box office': 'Film',
  'premium movies': 'Film', blockbuster: 'Film', 'hbo group': 'Film', 'hbo go': 'Film', actions: 'Film', action: 'Film',
  sports: 'Olahraga', sport: 'Olahraga', olahraga: 'Olahraga', 'sport tv': 'Olahraga', motorsport: 'Olahraga',
  'auto / motor': 'Olahraga', 'auto/motor': 'Olahraga', automotive: 'Olahraga', fishing: 'Olahraga',
  'スポーツ': 'Olahraga', viaplay: 'Olahraga', 'optus sport': 'Olahraga', 'tv olahraga': 'Olahraga', 'indo sports': 'Olahraga',
  news: 'Berita', berita: 'Berita', informasi: 'Berita', 'interactive;news': 'Berita', 'business;news': 'Berita',
  weather: 'Berita', business: 'Berita', 'news channel': 'Berita', 'world news': 'Berita', 'tv berita': 'Berita',
  'berita dan informasi': 'Berita',
  documentary: 'Dokumenter', documentaries: 'Dokumenter', dokumenter: 'Dokumenter', knowledge: 'Dokumenter', science: 'Dokumenter',
  kids: 'Anak-anak', 'kids channel': 'Anak-anak', children: 'Anak-anak', animation: 'Anak-anak', kartun: 'Anak-anak',
  'anak-anak': 'Anak-anak', anak: 'Anak-anak',
  music: 'Musik', musik: 'Musik', radio: 'Musik',
  religious: 'Religi', religion: 'Religi', religi: 'Religi', islami: 'Religi', rohani: 'Religi', 'religi dan dakwah': 'Religi',
  'tv dakwah': 'Religi', "tilawah alqur'an": 'Religi', "tilawah alqur'an juz": 'Religi', 'tilawah alquran': 'Religi',
  adult: 'Dewasa', xxx: 'Dewasa', '18+': 'Dewasa',
  education: 'Edukasi', edukasi: 'Edukasi', pendidikan: 'Edukasi',
  international: 'TV Internasional', internasional: 'TV Internasional', 'tv internasional': 'TV Internasional',
  'tv luar negeri': 'TV Internasional', 'luar negeri': 'TV Internasional', 'tv asia': 'TV Internasional',
};

const COUNTRY_GROUP_RE = /^(?:italy|italia|saudi(?:\s+arabia)?|malaysia(?:\s+tv)?|my(?:\s*[^\w\s]+)?|uae(?:\s*&\s*arab)?|arab(?:ia)?|middle\s*east|india(?:\s+tv)?|spain|espana|españa|philippines|egypt|korea|south\s*korea|united\s*kingdom|uk|england|thailand|germany|deutschland|brazil|brasil|united\s*states|usa|us|live\s*tv\s*-\s*usa|japan|china|taiwan(?:\s*\/\s*hk)?|hong\s*kong|macau|(?:mediacorp\s+)?singapore|singapura|brunei|cambodia(?:\s+tv)?|myanmar(?:\s*\/\s*laos)?|laos|iran(?:\s*[^\w\s]+)?|(?:tv\s+)?asia|europe|europea|vietnam|turkey|france|russia|canada|australia(?:\s+tv)?|latam|latin\s*america|(?:tv\s+)?luar\s*negeri|af\s*\|\s*dstv|international|internasional|tv\s*internasional|world\s*tv)$/iu;

const genericGroups = new Set([
  '', '-', 'undefined', 'unknown', 'uncategorized', 'other', 'others', 'lainnya', 'all', 'semua', 'info',
  'general', 'entertainment', 'hiburan', 'tv hiburan', 'umum', 'tv', 'live', 'live tv', 'iptv', 'playlist',
  'lifestyle', 'tv lifestyle', 'variety', 'drama', 'series', 'comedy', 'family', 'cooking', 'culture', 'culture;lifestyle',
  'entertainment & lifestyle', 'vision+', 'vision', 'radio', 'shop', 'shopping', 'update', 'test-1', 'no signal',
  'suplemen', 'shareext@relax', 'relax',
  'sports', 'sport', 'olahraga', 'tv olahraga', 'indo sports', 'sports & lifestyle', 'auto / motor', 'channel | motogp & f1',
  'スポーツ', 'viaplay', 'vip sport 1', 'vip sport 2', 'vip sport 3', 'optus sport',
  'indonesia', 'nasional', 'tv indonesia', 'tv nasional', 'lokal', 'local', 'local channels', 'daerah', 'nusantara', 'publik', 'legislative', 'tvri', 'tvri group', 'tv nasional dan daerah',
  'pl itz reiza', 'nasional digital',
  'live event', 'live events', 'event', 'events',
  'world news', 'tv berita', 'berita dan informasi',
  'pluto', 'pluto tv', 'samsung', 'samsung tv plus', 'roku', 'tcl', 'xumo', 'airtel', 'plex', 'tubi', 'distrotv', 'stirr',
]);

export function extractEventSchedule(channel) {
  if (!channel || typeof channel !== 'object') return null;
  const text = `${channel.name || ''} ${channel.group || ''}`;
  const wibMatch = /(?:\bJAM\s*|\bPUKUL\s*|\[[^\]]*?)(\d{1,2}[:.]\d{2})\s*WIB\b/i.exec(text)
    || /\|\s*(\d{1,2}[:.]\d{2})(?:\s+\d{1,2}\/\d{1,2})?/i.exec(text)
    || /^\s*(\d{1,2}[:.]\d{2})\s+\d{1,2}\/\d{1,2}\b/i.exec(channel.name || '');
  if (wibMatch?.[1]) {
    return `${wibMatch[1].replace('.', ':')} WIB`;
  }
  if (Number.isFinite(channel.eventStart) && channel.eventStart > 1_000_000_000) {
    try {
      const formatted = new Intl.DateTimeFormat('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'Asia/Jakarta',
      }).format(channel.eventStart * 1000).replace('.', ':');
      return `${formatted} WIB`;
    } catch {}
  }
  return null;
}

const GOBLOG_BONE_GEULIS_EVENT_GROUP_RE = /^(?:live\s+(?!tv\b)(?:football|ucl|uel|uecl|epl|serie\s*a|la\s*liga|laliga|bundesliga|ligue\s*1|motogp|f1|ufc|wwe|badminton|bola|match|events?)|(?:#\s*[^\w]*\s*)?(?:event\s*(?:gp|f1|motogp|bola|sport)|afc\s*(?:qatar|champions(?:\s*league)?)|africa\s*cup(?:\s*of\s*nations)?|liga\s*1\s*&\s*2)|upcoming\s*\||jadwal\s*live|events?$)/iu;

export function isLiveEventChannel(channel) {
  if (!channel || typeof channel !== 'object') return false;
  if (channel.category === 'Live Event') return true;
  const rawGroup = String(channel.group || '').replace(/^[^\p{L}\p{N}#]+/gu, '').trim();
  if (/live\s*tv\s*-\s*usa/i.test(rawGroup)) return false;
  if (GOBLOG_BONE_GEULIS_EVENT_GROUP_RE.test(rawGroup)) return true;
  const text = `${channel.group || ''} ${channel.name || ''}`.toLowerCase();
  if (/\b(live\s*events?|special\s*events?|365\s*event|sky[\s-]*live[\s-]*event|main\s*event|liga\s*bri\s*event|afc\s*live|xoilac\w*|jadwal\s*live|upcoming|matchday|kick\s*-?\s*off|pay[\s-]*per[\s-]*view|ppv|sprtspass|fawa|court\s*\d+|pitch\s*\d+|rink\s*\d+|mat\s*\d+)\b/i.test(text)) {
    return true;
  }
  if (/^\s*\[(?:nfl|nba|nhl|mlb|ufc|mma|f1|motogp|epl|ucl|uel|mls|liga|serie\s*a|la\s*liga|bundesliga|\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})[^\]]*\]/i.test(channel.name || '')) {
    return true;
  }
  if (['Sepak Bola', 'Badminton', 'Olahraga Voli', 'Olahraga'].includes(channel.category)) {
    if (/\b(vs\.?|versus|live\s*now|live\s*match|bri\s*(?:liga\s*1|super\s*league)|pegadaian\s*championship|world\s*cup|worldcup|premier\s*league|serie\s*a|bundes\s*liga|bundesliga|la\s*liga|champions\s*league|ucl\s*champions?)\b/i.test(text)) {
      return true;
    }
  }
  return false;
}

export function inferSportDiscipline(channel) {
  if (!channel || typeof channel !== 'object') return 'Olahraga';
  if (['Sepak Bola', 'Badminton', 'Olahraga Voli'].includes(channel.category)) return channel.category;
  const text = `${channel.name || ''} ${channel.group || ''}`;
  if (/badminton|bulu\s?tangkis|\bbwf\b|all\s*england|thomas\s*cup|uber\s*cup|sudirman\s*cup/i.test(text)) {
    return 'Badminton';
  }
  if (/\bvoli\b|volley|proliga|livoli|\bvnl\b|\bfivb\b|\bkovo\b|red\s*sparks/i.test(text)) {
    return 'Olahraga Voli';
  }
  if (
    !/\bstrongman\b/i.test(text)
    && (
      /sepak\s?bola|\bsoccer\b|liga\s*(?:[12]|italia|inggris|spanyol|jerman|prancis|indonesia|bri|champion)|bri\s*(?:liga|super\s*league)|pegadaian\s*championship|premier\s*league|\bepl\b|champions\s*league|\bucl\b|\buel\b|\buecl\b|europa\s*league|conference\s*league|la\s?liga|serie\s*a|bundes\s?liga|ligue\s*1|eredivisie|copa\s*america|africa\s*cup|\bafc\b|\baff\b|world\s?cup|\bfifa\+?\b|\buefa\b|xoilac|\bmutv\b|\blfctv\b|barca\s*tv|real\s*madrid|fc\b|\bvs\.?\b/i.test(text)
      || (/\bfootball\b/i.test(text) && !/\b(nfl|american\s*football|college\s*football|ncaa)\b/i.test(text))
    )
    && !/\b(formula\s*1|\bf1\b|motogp|grand\s*prix|\bufc\b|\bmma\b|\bwwe\b|tennis|kickboxing|combat|boxing|\bnba\b|\bmlb\b|\bnfl\b|\bnhl\b)\b/i.test(text)
  ) {
    return 'Sepak Bola';
  }
  return 'Olahraga';
}

export function extractLiveEventMeta(channel) {
  if (!channel || typeof channel !== 'object') return { repoSources: [], arenaLabel: '', schedule: null };
  const rawTags = new Set();
  const pushRepoTag = val => {
    const v = String(val || '').toLowerCase();
    if (/bone\s*tv|bonetv/i.test(v)) rawTags.add('Bone TV');
    if (/geulis/i.test(v)) rawTags.add('Geulis TV');
    if (/goblog/i.test(v)) rawTags.add('Goblog TV');
  };
  pushRepoTag(channel.providerTag);
  pushRepoTag(channel.sourceName);
  pushRepoTag(channel.group);
  if (Array.isArray(channel.repoTags)) {
    for (const tag of channel.repoTags) pushRepoTag(tag);
  }
  if (Array.isArray(channel.sourceNames)) {
    for (const s of channel.sourceNames) pushRepoTag(s);
  }

  const text = `${channel.group || ''} ${channel.name || ''}`;
  let arenaLabel = '';
  if (/afc\s*champions|afc\s*qatar|afc\s*live/i.test(text)) arenaLabel = 'AFC Champions';
  else if (/ucl|champions\s*league/i.test(text) && !/strongman/i.test(text)) arenaLabel = 'UEFA Champions';
  else if (/live\s*epl|premier\s*league|liga\s*inggris/i.test(text)) arenaLabel = 'Premier League';
  else if (/live\s*serie\s*a|liga\s*italia/i.test(text)) arenaLabel = 'Serie A';
  else if (/live\s*la\s*liga|liga\s*spanyol|laliga/i.test(text)) arenaLabel = 'LaLiga';
  else if (/liga\s*1|bri\s*liga|liga\s*bri|super\s*league/i.test(text)) arenaLabel = 'Liga 1 Indonesia';
  else if (/africa\s*cup/i.test(text)) arenaLabel = 'Africa Cup';
  else if (/world\s*cup|piala\s*dunia/i.test(text)) arenaLabel = 'World Cup';
  else if (/motogp|event\s*gp|\bf1\b|formula\s*1/i.test(text)) arenaLabel = 'MotoGP & F1';
  else if (/fight|ufc|mma|wwe|combat|kickboxing|boxing/i.test(text)) arenaLabel = 'Fight & MMA';
  else if (/tennis|wimbledon/i.test(text)) arenaLabel = 'Tennis Live';
  else if (/badminton|bulu\s*tangkis|\bbwf\b/i.test(text)) arenaLabel = 'Badminton Live';
  else if (/\bvoli\b|volley|\bvnl\b/i.test(text)) arenaLabel = 'Voli Live';
  else if (/nba|mlb|nfl|nhl/i.test(text)) arenaLabel = 'US Major Sports';
  else if (/365\s*event/i.test(text)) arenaLabel = '365 Live Event';
  else if (/asian\s*games|sea\s*games|olympic/i.test(text)) arenaLabel = 'Multi-Event Asia';
  else if (/geulis\s*special\s*event/i.test(text)) arenaLabel = 'Geulis Special Event';
  else if (/sky[\s-]*live[\s-]*event|main\s*event/i.test(text)) arenaLabel = 'Sky Main Event';
  else if (/live\s*event\s*now/i.test(text)) arenaLabel = 'Live Event Now';
  else if (isLiveEventChannel(channel)) arenaLabel = 'Live Event';

  return {
    repoSources: [...rawTags],
    arenaLabel,
    schedule: extractEventSchedule(channel),
  };
}

const categoryCache = new Map();
export function inferCategory(name = '', group = '', url = '') {
  return memoValue(categoryCache, `${name}\u0000${group}\u0000${url}`, () => inferCategoryUncached(name, group, url));
}

function inferCategoryUncached(name = '', group = '', url = '') {
  const cleaned = String(group || '').trim();
  const hadLeadingDecor = /^[^\p{L}\p{N}]+/u.test(cleaned);
  const strippedGroup = cleaned.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})\]]+$/gu, '').replace(/\s+/g, ' ').trim();
  const lowerGroup = strippedGroup.toLowerCase();
  const cleanName = String(name || '').replace(/^[,;]+\s*/, '').trim();
  const nameLower = cleanName.toLowerCase();
  const combined = `${cleanName} ${strippedGroup}`;
  const isCountryGroup = COUNTRY_GROUP_RE.test(lowerGroup);
  const isSemicolonIptvGroup = strippedGroup.includes(';');
  const isNoSignalOrTestGroup = /^(?:no\s*signal|test[\s-]*\d*|update)$/i.test(lowerGroup);
  const isGenericOrBroadGroup = !cleaned
    || genericGroups.has(lowerGroup)
    || isCountryGroup
    || hadLeadingDecor
    || isSemicolonIptvGroup
    || isNoSignalOrTestGroup;

  let hostLower = '';
  if (url) {
    try { hostLower = new URL(url).hostname.toLowerCase(); } catch { hostLower = ''; }
  }

  // 1. Adult filter first
  if (/playboy|sextreme|venus|penthouse|brazzers|redlight|hustler|\bxxx\b|\b18\+\b|\bdewasa\b|adult(?! swim)/i.test(combined)) {
    return 'Dewasa';
  }

  // 2. Live Events & Scheduled Matchups (aligned across Bone TV, Geulis TV & Goblog TV)
  const isLiveTvCountryGroup = /live\s*tv\s*-\s*usa/i.test(lowerGroup);
  if (
    !isLiveTvCountryGroup
    && (
      GOBLOG_BONE_GEULIS_EVENT_GROUP_RE.test(strippedGroup)
      || /live\s*events?|special\s*events?|365\s*event|sky[\s-]*live[\s-]*event|liga\s*bri\s*event|afc\s*live|asian\s*games\s*20\d\d|\bm\s*live\s*\d+\b|xoilac\w*|\bppv\b|pay[\s-]*per[\s-]*view|jadwal\s*live|sprtspass|\bfawa\b/i.test(combined)
      || /^\s*\[(?:nfl|nba|nhl|mlb|ufc|mma|boxing|f1|motogp|tennis|wwe|\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})[^\]]*\]/i.test(cleanName)
      || /matchday|kick\s*-?\s*off|\bcourt\s*\d+\b|\bpitch\s*\d+\b|\bevent\s*\d+\b|\bvs\.?\b|\bversus\b/i.test(cleanName)
      || (/\b(sport|sports|olahraga|nba|nfl|nhl|mlb|ufc|league|cup)\b/i.test(combined) && /\s+at\s+/i.test(nameLower))
    )
  ) {
    return 'Live Event';
  }

  // 3. Specific Sports: Badminton, Volleyball, Football (Sepak Bola)
  if (/badminton|bulu\s?tangkis|\bbwf\b|all england|thomas cup|uber cup|sudirman cup|(indonesia|malaysia|japan|china|korea|denmark|french|all england|arctic|thailand|taipei|hong kong|singapore|india)\s+(open|masters)|world tour finals/i.test(combined)) {
    return 'Badminton';
  }
  if (/\bvoli\b|volley|proliga|livoli|\bvnl\b|\bfivb\b|\bkovo\b|red sparks|\bavc\b/i.test(combined)) {
    return 'Olahraga Voli';
  }
  if (
    !/\bstrongman\b/i.test(combined)
    && (
      /sepak\s?bola|\bsoccer\b|liga\s*(?:[12]|italia|inggris|spanyol|jerman|prancis|indonesia)|bri\s*(?:liga|super\s*league)|pegadaian\s*championship|premier league|\bepl\b|champions league|\bucl\b|europa league|conference league|la\s?liga|serie a|bundes\s?liga|ligue 1|eredivisie|copa america|africa\s*cup|\beuro 20\d\d\b|world\s?cup|piala (dunia|presiden|asia|aff|indonesia)|timnas|\baff\b|\bafc\b|arena\s*bola|persib|persija|persebaya|arema|bali united|psm makassar|borneo fc|el clasico|fa cup|carabao cup|saudi pro league|\bfifa\+?\b|\buefa\b|\bmutv\b|\blfctv\b|barca\s*tv|fcb\s*tv|real\s*madrid\s*tv|inter\s*tv|milan\s*tv|celtic\s*tv|caze\s*tv|j[\s-]*league|roshn\s*saudi|golazo/i.test(combined)
      || (/\bfootball\b/i.test(combined) && !/\b(nfl|american\s*football|college\s*football|ncaa)\b/i.test(combined))
    )
  ) {
    return 'Sepak Bola';
  }

  // 4. Preserve truly custom user-defined groups (e.g. "News, World") when not a generic/country/emoji/IPTV-composite group
  if (!isGenericOrBroadGroup) {
    if (categoryAliases[lowerGroup]) return categoryAliases[lowerGroup];
    if (/indones|nasional|lokal|daerah|nusantara|tvri|cctv\s*(?:cirebon|yogyakarta|jogja|kota)|itz\s*reiza/i.test(lowerGroup)) return 'TV Indonesia';
    if (/movie|film|cinema|bioskop|blockbuster|box\s*office|hbo/i.test(lowerGroup)) return 'Film';
    if (/kid|anak|cartoon|kartun|animasi/i.test(lowerGroup)) return 'Anak-anak';
    if (/docu|dokumenter|knowledge|pengetahuan|alam/i.test(lowerGroup)) return 'Dokumenter';
    if (/music|musik|radio/i.test(lowerGroup)) return 'Musik';
    if (/relig|islam|rohan|dakwah|tilawah|alqur'?an|murottal|christian/i.test(lowerGroup)) return 'Religi';
    if (/edu|pendidikan/i.test(lowerGroup)) return 'Edukasi';
    if (/berita|informasi|world\s*news|\bnews\b/i.test(lowerGroup) && !lowerGroup.includes(',')) return 'Berita';
    if (/sport|olahraga|スポーツ|viaplay|dazn|bein|spotv|espn|racing|fight|motogp|f1|sea\s*games|seagames/i.test(lowerGroup)) {
      if (/\bnasa\s*tv\b/i.test(cleanName)) return 'Dokumenter';
      return 'Olahraga';
    }
    if (/luar\s*negeri|internasional|international/i.test(lowerGroup)) return 'TV Internasional';
    if (/hiburan|lifestyle|entertainment/i.test(lowerGroup)) return 'Hiburan';
    return cleaned;
  }

  // 5. Deep Channel Content Classification (runs across generic, country, emoji, and platform groups!)
  // 5a. Documentary, Science, Space, Nature & True Crime (checked before Sports/Entertainment so NASA TV, MagellanTV, etc. classify accurately)
  if (
    /\b(nasa\s*tv|national\s*geographic|nat\s*geo|discovery|animal\s*planet|history|love\s*nature|smithsonian|curiosity|docu|documentary|dokumenter|bbc\s*earth|magellantv|mythbusters|naturetime|inwild|inwonder|real\s*wild|real\s*crime|true\s*crime|bondi\s*vet|pbs\s*science|pbs\s*antiques|48\s*hours|dateline|ion\s*mystery|asharq\s*doc|asharq\s*discovery)\b/i.test(combined)
    || /^wonder\b/i.test(nameLower)
  ) {
    return 'Dokumenter';
  }

  // 5b. Kids & Anime (Anak-anak)
  if (
    /\b(cartoon|kartoon|disney|nick|nickelodeon|nicktoons|baby|babies|tooncast|discovery\s*kids|boomerang|cbeebies|pbs\s*kids|animax|aniplus|anime|spacetoon|mentari\s*tv|ceria|horee|moonbug|cocomelon|peppa|dunia\s*anak|atfal|zoo\s*moo|zoomoo|toongoggles|toon\s*goggles|mr\.?\s*bean\s*animated|ryan\s*and\s*friends|hunter\s*x\s*hunter|inuyasha|naruto|sailor\s*moon|like\s*nastya|strawberry\s*shortcake|sonic\s*the\s*hedgehog|teletubbies|rainbow\s*kingdom|lego\s*channel|my\s*little\s*pony|ninja\s*kidz|power\s*rangers|rainbow\s*rangers|sensical|transformers|kids?\b|anak\b|junior\b|jr\.?\b)\b/i.test(combined)
    || /^pop(?:\s*\(|$)/i.test(nameLower)
  ) {
    return 'Anak-anak';
  }

  // 5c. Movies & Cinema (Film)
  if (
    /\b(hbo|cinemax|starmax|action\s*max|more\s*max|cinema|sinema|bioskop|blockbuster|cinecanal|cinelife|de\s*pelicula|amc\b|tcm\b|tmc\b|movies?|moviesphere|filmrise|film\b|studio\s*universal|universal\s*(?:cinema|premiere|monsters|westerns)|celestial|thrill|hits\s*movies|galaxy\s*premium|my\s*cinema|mytime\s*movie|paramount|axn\b|imc\b|kix\b|zee\s*(?:bioskop|cinema|bollywood|anmol\s*cinema)|and\s*pictures|sony\s*pix|box\s*office|hallmark|flixfling|romcoms?|mgm\s*presents|magnolia\s*selects|romedy\s*now|mn\+|mn\s*plus|mnx\b|hi[\s-]*yah|kcm\b|rcm\b|kmovies|tvn\s*movies|rotana\s*(?:cinema|classic)|tcl\s*(?:horror|action|romance|holiday))\b/i.test(combined)
  ) {
    return 'Film';
  }

  // 5d. Music (Musik) — keep Indonesian regional visual radio (Suara Surabaya) in TV Indonesia
  if (
    !/\bsuara\s*surabaya\b/i.test(nameLower)
    && /\b(mtv\b|vh1\b|htv\b|stingray|vevo|now\s*(?:70s|80s|90s|rock)|qwest\s*tv|trace\s*(?:urban|latina|afro|gospel|mizik|jamaica)|afrobeats|kiss\s*kiss|9x\s*(?:jhakaas|tashan|jalwa)|rotana\s*(?:music|clip|khalijia)|mazzika|wanasah|clubbing\s*tv|mezzo|prambors|dangdut|mivo\s*music|hits\s*music|music|musik)\b/i.test(combined)
  ) {
    return 'Musik';
  }

  // 5e. Religious (Religi)
  if (
    /\b(cristov|enlace|esne|relig|religion|islami?|muslim|tilawah|alqur'?an|quran|qur'an|murottal|dakwah|kajian|surah|makkah|madinah|nabawi|sunnah|sunna|rodja|aswaja|tv\s?mu|tv9|ikim|salam\s*hd|izzah|insan\s*tv|surau|muadz|wesal|ahsan|mgi\s*tv|reformed|uchannel|ewtn|cbn\b|tbn\b|god\s*tv|christian|gospel|catholic|bible|dhamma|al[\s-]*iman|naajiya|mqtv|aastha|cgntv|peace\s*tv|iqraa|al\s*majd|huda\s*tv)\b/i.test(combined)
  ) {
    return 'Religi';
  }

  // 5f. News, Business & Weather (Berita)
  if (
    /\b(cnn|cnbc|noticia|24\s*horas|news|berita\w*|informasi|voice\s*of\s*america|\bvoa\b|jakarta\s*globe\w*|astro\s*awani|telesur|congreso|al\s*jazeera|al\s*arabiya|al\s*hadath|al\s*ekhbariya|bbc\s*(?:world|news)|cna\b|channel\s*news|sky\s*news|euronews|bloomberg|france\s*24|\bdw\b|nhk\s*world|cgtn|trt\s*world|tv\s?one|tvone|metro\s?tv|kompas\s?tv|inews|idx\s*channel|\bbtv\b|berita\s?satu|sea\s*today|mnc\s*news|sindonews|okezone\s*tv|accuweather|weatherspy|weather|oan\s*plus|oanplus|usa\s*today|yahoo!\s*finance|arirang|3catinfo|aaj\s*tak|abante|bilyonaryo|tgcom|rai\s*news)\b/i.test(combined)
  ) {
    return 'Berita';
  }

  // 5g. Education (Edukasi)
  if (/\b(edu|education|edukasi|tv\s*edukasi|didik(?:\s*tv|\s*kpm)?|dltv|pendidikan|belajar|sekolah|kampus|university|universitas|ted\b|ebs\s*[12e]\b)\b/i.test(combined)) {
    return 'Edukasi';
  }

  // 5h. General Sports (Olahraga) — also matches compound sport names like DubaiSports, ArenaSport, SportTV, PlaySports
  if (
    /(?:\b(?:espn|olahraga|sukan|golf|motogp|formula\s?1|f1|ufc|mma|wwe|wrestling|nba|nfl|nhl|mlb|tennis|supertennis|wimbledon|bein|spotv\d*|fubo|dazn|viaplay|optus|eurosport|astro\s*arena|ssc\d*|red\s*bull|redbull|motorvision|mtrspt|powernation|fuel\s*tv|racer|racing|auto\s*\/?\s*motor|flohockey|floracing|hard\s*knocks|strongman|unbeaten|eleven\s*\d|arena\s*(?:esport|fight|[1-6])|sony\s*ten|poker|outdoor\s*channel|billiard|billiyard|boxing|kickboxing|combat|ringside|alkass|al\s*kass|el[\s-]*heddaf|match!)\b|[a-z0-9]*sports?\b|スポーツ)/i.test(combined)
  ) {
    return 'Olahraga';
  }

  // 5i. Indonesian National, Public & Regional TV (TV Indonesia)
  if (
    /^(indonesia|tv indonesia|nasional|tv nasional|lokal|tv lokal|local|local tv|local channels?|tv daerah|daerah|nusantara|publik|legislative|legislatif|indo tv|indonesia tv|saluran indonesia|pl itz reiza|nasional digital)$/i.test(lowerGroup)
    || (
      !/\bphim\b|tổng\s*hợp/i.test(cleanName)
      && /\b(indonesia|indonesiana|nusantara|rcti\w*|sctv|indosiar|trans\s?7|trans\s?tv|transtv|tvri|mdtv|net\.?\s?tv|net\s+hd|mnctv|mnc\s?tv|\bgtv\b|global\s*tv|antv|\bmoji\b|\brtv\b|rajawali\s?tv|garuda\s?tv|sinpo\s?tv|sin\s*po|jak\s?tv|\bjtv\b|bali\s?tv|daai\s?tv|jawapos\s?tv|jawa\s*pos|bandung\s?tv|jogja\s?tv|surabaya\s?tv|aditv|tatv|sbo\s*tv|madu\s*tv|sakti\s*tv|banten\s*tv|radar\s*(?:tv|lampung|cirebon|tasik)|riau\s*tv|aceh\s*tv|padang\s*tv|sriwijaya\s*tv|bengkulu\s*tv|lampung\s*tv|tegar\s*tv|bungo\s*tv|jambi\s*tv|pontianak\s*tv|ruai\s*tv|sampit\s*tv|huma\s*betang|banjar\s*tv|duta\s*tv|kaltim\s*tv|balikpapan\s*tv|fajar\s*tv|celebes\s*tv|kawanua\s*tv|palu\s*tv|sasambo\s*tv|selaparang\s*tv|timor\s*tv|afb\s*tv|afbtv|kupang|papua\s*tv|tvku|rbtv|ugtv|brtv|bms\s*tv|caruban\s*tv|carubantv|hanacaraka\s*tv|jagantara\s*tv|rctv\s*cirebon|dhoho\s*tv|efarina\s*tv|kilisuci\s*tv|salira\s*tv|suara\s*surabaya|magna\s*channel|mbg\s*tv|rri\s*net|gpr\s*tv|tvr\s*parlemen|dpr\s*tv|mgstv|mgs\s*tv|puja\s*tv|sangaji\s*tv|matrix\s*tv|aktv|idtv|astha\s*tv|davika\s*tv|inspira\s*tv|elshinta|myrepublic)\b/i.test(cleanName)
    )
    || /\((vidio|denstv|detik|vision\+?|rcti\+?|transmedia|cubmu|useetv|indihome)\)/i.test(cleanName)
    || (
      hostLower
      && !isCountryGroup
      && (
        hostLower.endsWith('.id')
        || hostLower.endsWith('.siar.us')
        || /(?:beritasatumedia|detik\.com|medcom\.id|rctiplus|mncnow|visionplus|transmedia|tvku\.tv|rbtvjogja|intechmedia|adyadigitalteknologi)/.test(hostLower)
      )
    )
  ) {
    return 'TV Indonesia';
  }

  // 5j. Foreign Country Groups -> clean 'TV Internasional'
  if (isCountryGroup) {
    return 'TV Internasional';
  }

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

function deriveNameFromLogoUrl(logoUrl) {
  if (!logoUrl) return '';
  try {
    const pathname = new URL(logoUrl).pathname;
    const base = decodeURIComponent(pathname.split('/').pop() || '')
      .replace(/\.(?:png|jpe?g|svg|webp|gif)$/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (base && base.length >= 2 && !/^(?:logo|icon|default|image|img|\d+)$/i.test(base)) {
      return base;
    }
  } catch {}
  return '';
}

function splitInfo(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if ((char === '"' || char === "'") && (!quote || quote === char)) quote = quote ? null : char;
    if (char === ',' && !quote) {
      const meta = line.slice(0, i);
      const afterComma = line.slice(i + 1).trim();
      // Handle malformed GeulisTV lines where comma precedes attributes (#EXTINF:-1, group-title="..." tvg-logo="...")
      if (/^(?:group-title|tvg-[a-z-]+|http-[a-z-]+)\s*=/i.test(afterComma)) {
        let innerQuote = null;
        for (let j = 0; j < afterComma.length; j++) {
          const ch = afterComma[j];
          if ((ch === '"' || ch === "'") && (!innerQuote || innerQuote === ch)) innerQuote = innerQuote ? null : ch;
          if (ch === ',' && !innerQuote) {
            return [`${meta} ${afterComma.slice(0, j)}`, afterComma.slice(j + 1).trim()];
          }
        }
        const extraAttrs = attributes(afterComma);
        const recovered = extraAttrs['tvg-name'] || deriveNameFromLogoUrl(extraAttrs['tvg-logo']);
        return [`${meta} ${afterComma}`, recovered];
      }
      return [meta, afterComma];
    }
  }
  return [line, ''];
}

// Expose the same EXTINF interpretation to mirror-curation checks, so a
// corrected runtime label cannot conceal a misleading downloadable label.
export function parseM3uInfoLine(line) {
  if (!/^#EXTINF:/i.test(String(line || '').trim())) return null;
  const [meta, name] = splitInfo(String(line).trim());
  return { name, attributes: attributes(meta) };
}

// Buang hanya ")" penutup yang tidak punya pasangan "(" — artefak playlist.
// URL seperti manifest(format=m3u8-cmaf) harus utuh apa adanya.
export function stripUnbalancedTrailingParens(value = '') {
  // Koma/titik koma di ujung baris adalah pemisah daftar, bukan bagian URL.
  let text = String(value).trim().replace(/[,;]+$/, '');
  let opens = (text.match(/\(/g) || []).length;
  let closes = (text.match(/\)/g) || []).length;
  while (closes > opens && text.endsWith(')')) {
    text = text.slice(0, -1).trimEnd();
    closes -= 1;
  }
  return text;
}

function webUrl(value, baseUrl) {
  try {
    const normalized = String(value || '').replace(/&amp;/gi, '&').trim();
    const url = new URL(normalized, baseUrl || undefined);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

// Boot aplikasi memanggil fungsi-fungsi murni ini berkali-kali untuk ribuan
// kanal (hydrasi, dedup, kategori, sort). Hasilnya deterministik, jadi disimpan
// dalam cache kecil yang dibatasi agar sesi panjang tidak menahan memori.
const MEMO_LIMIT = 8000;
function memoValue(cache, key, compute) {
  if (cache.has(key)) return cache.get(key);
  const value = compute();
  if (cache.size >= MEMO_LIMIT) cache.clear();
  cache.set(key, value);
  return value;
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

function decodeBase64Utf8(input) {
  try {
    const clean = String(input).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (!clean || clean.length < 8 || /[^A-Za-z0-9+/=]/.test(clean)) return '';
    const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, '=');
    if (typeof Buffer !== 'undefined') return Buffer.from(padded, 'base64').toString('utf8');
    const bytes = Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

function cleanExtractedUrlToken(token) {
  return String(token || '')
    .replace(/\\_/g, '_')
    .replace(/(\+\+|\*\*|~~)+$/g, '')
    .replace(/[)>\]"'`]+$/g, '')
    .trim();
}

export function sanitizePlaylistUrlInput(rawInput) {
  let text = String(rawInput || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!text) return '';
  const mdMatch = /\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i.exec(text);
  if (mdMatch?.[1]) return cleanExtractedUrlToken(mdMatch[1]);
  const embeddedUrl = /(https?:\/\/[^\s"'<>]+)/i.exec(text);
  if (embeddedUrl?.[1]) return cleanExtractedUrlToken(embeddedUrl[1]);
  const cleaned = cleanExtractedUrlToken(text.replace(/^[+*~[\]()]+/, ''));
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(cleaned)) return `https://${cleaned}`;
  return cleaned;
}

export function unwrapPlaylistPayload(rawInput) {
  let text = String(rawInput || '').replace(/^\uFEFF/, '').trim();
  if (!text) return '';

  // 1. Unwrap data:...;base64,... URIs (e.g. from JSON proxy wrappers when get.php sends attachment/audio MIME)
  const dataUriMatch = /^data:[^,]*;base64,([\s\S]+)$/i.exec(text);
  if (dataUriMatch?.[1]) {
    const decoded = decodeBase64Utf8(dataUriMatch[1]);
    if (decoded) text = decoded.replace(/^\uFEFF/, '').trim();
  }

  // 2. Unwrap raw Base64-encoded M3U / JSON payloads (e.g. echo base64_encode($m3u) in get.php)
  if (!/^#EXTM3U|^#EXTINF|^#KODIPROP|^[\[{]|^</im.test(text) && /^[A-Za-z0-9+/=\r\n_-]{16,}$/.test(text)) {
    const decoded = decodeBase64Utf8(text);
    if (decoded && /^#EXTM3U|^#EXTINF|^#KODIPROP|^[\[{]/im.test(decoded.trim())) {
      text = decoded.replace(/^\uFEFF/, '').trim();
    }
  }

  // 3. Strip <pre>...</pre> or PHP Notice/Warning HTML lines preceding real #EXTM3U / #EXTINF / #KODIPROP directives
  if (/<pre[\s>]/i.test(text) && /#EXTM3U|#EXTINF/i.test(text)) {
    text = text.replace(/<\/?pre[^>]*>/gi, '').trim();
  }
  const m3uStart = /^(?:#EXTM3U|#EXTINF[:\s]|#KODIPROP:)/im.exec(text);
  if (m3uStart && m3uStart.index > 0) {
    const prefix = text.slice(0, m3uStart.index);
    if (!/<html[\s>]|<!doctype\s+html/i.test(prefix)) {
      text = text.slice(m3uStart.index).trim();
    }
  }

  return text;
}

export function isRecognizedPlaylist(rawInput) {
  const text = unwrapPlaylistPayload(rawInput);
  if (!text) return false;
  if (/^(?:<\?xml[\s\S]{0,200})?<MPD[\s>]/i.test(text)) return true;
  if (!/^\s*</.test(text) && /^#EXTM3U|^#EXTINF[:\s]|^#KODIPROP:|^#EXTVLCOPT:|^#EXTGRP:/im.test(text)) return true;
  if (/^[\[{]/.test(text)) {
    try {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed) ? parsed : (parsed?.channels || parsed?.streams || parsed?.list || parsed?.data);
      return Array.isArray(arr) && arr.some(item => item && typeof (item.url || item.stream || item.stream_url || item.file || item.link) === 'string');
    } catch {
      return false;
    }
  }
  return false;
}

const VIDIO_STATION_BY_ID = new Map([
  ['204', 'SCTV'],
  ['205', 'Indosiar'],
  ['206', 'Moji'],
  ['665', 'RCTI'],
  ['733', 'Trans TV'],
  ['734', 'Trans7'],
  ['777', 'Metro TV'],
  ['782', 'ANTV'],
  ['783', 'tvOne'],
  ['870', 'MNCTV'],
  ['874', 'Kompas TV'],
  ['875', 'MDTV'],
  ['6441', 'TVRI'],
  ['8237', 'Mentari TV'],
]);

// Verified DensTV live channel path ground truth (prevents mislabeled third-party M3U entries such as h207=Moji labeled as Indosiar, h210=BTV labeled as Moji, or h10=RTV labeled as Garuda TV)
const DENSTV_HD_STATION_BY_PATH = new Map([
  ['h/h235', { name: 'Indosiar', key: 'indosiar' }],
  ['h/h207', { name: 'Moji', key: 'moji' }],
  ['h/h210', { name: 'BTV', key: 'btv' }],
  ['h/h217', { name: 'SCTV', key: 'sctv' }],
  ['h/h10', { name: 'RTV', key: 'rtv' }],
  ['h/h12', { name: 'Metro TV', key: 'metrotv' }],
  ['h/h17', { name: 'TVRI', key: 'tvri' }],
  ['h/h37', { name: 'Nusantara TV', key: 'nusantaratv' }],
  ['h/h40', { name: 'tvOne', key: 'tvone' }],
  ['h/h223', { name: 'MDTV', key: 'mdtv' }],
  ['h/h233', { name: 'Rodja TV', key: 'rodjatv' }],
  ['h/h313', { name: 'BTV', key: 'btv' }],
  ['h/h314', { name: 'Berita Satu', key: 'beritasatu' }],
  ['s/s05', { name: 'JTV', key: 'jtv' }],
  // s/s07 is quarantined below: its tested pictures are not ANTV.
  ['s/s104', { name: 'Kompas TV', key: 'kompastv' }],
]);

// TVRI's official OTT uses a distinct /live/eds/<station>/ path for each
// national, regional, World and Sport feed. Third-party catalogs sometimes call
// all of them "TVRI" or even label Jateng as "TVRI Nasional". Never group a
// regional stream with the national feed just because its playlist name is wrong.
const TVRI_STATION_BY_SLUG = new Map(Object.entries({
  nasional: 'TVRI Nasional', tvriworld: 'TVRI World', sporthd: 'TVRI Sport',
  aceh: 'TVRI Aceh', ambon: 'TVRI Maluku', babel: 'TVRI Bangka Belitung',
  bali: 'TVRI Bali', bengkulu: 'TVRI Bengkulu', dki: 'TVRI Jakarta',
  gorontalo: 'TVRI Gorontalo', jabar: 'TVRI Jawa Barat', jambi: 'TVRI Jambi',
  jateng: 'TVRI Jawa Tengah', jatim: 'TVRI Jawa Timur', jogjakarta: 'TVRI Yogyakarta',
  kalbar: 'TVRI Kalimantan Barat', kalsel: 'TVRI Kalimantan Selatan',
  kalteng: 'TVRI Kalimantan Tengah', kaltim: 'TVRI Kalimantan Timur',
  lampung: 'TVRI Lampung', ntb: 'TVRI Nusa Tenggara Barat', ntt: 'TVRI Nusa Tenggara Timur',
  pabar: 'TVRI Papua Barat', papua: 'TVRI Papua', riau: 'TVRI Riau',
  sulbar: 'TVRI Sulawesi Barat', sulsel: 'TVRI Sulawesi Selatan',
  sulteng: 'TVRI Sulawesi Tengah', sultra: 'TVRI Sulawesi Tenggara', sulut: 'TVRI Sulawesi Utara',
  sumbar: 'TVRI Sumatera Barat', sumsel: 'TVRI Sumatera Selatan', sumut: 'TVRI Sumatera Utara',
}));

function officialTvriName(rawName, url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== 'ott-balancer.tvri.go.id') return '';
    const slug = /^\/live\/eds\/([^/]+)\/hls\//i.exec(parsed.pathname)?.[1]?.toLowerCase();
    const station = TVRI_STATION_BY_SLUG.get(slug);
    if (!station) return '';
    const quality = /\b(?:2160p|1080[pi]|720[pi]|576[pi]|480[pi]|360[pi]|4K|UHD|FHD|HD|SD)\b/i.exec(String(rawName || ''))?.[0];
    const qualitySuffix = quality ? (/^\d/.test(quality) ? ` (${quality})` : ` ${quality}`) : '';
    const unavailableSometimes = /\[not\s*24\s*\/\s*7\]/i.test(String(rawName || '')) ? ' [Not 24/7]' : '';
    return `${station}${qualitySuffix}${unavailableSometimes}`;
  } catch { return ''; }
}

const OXYGEN_STATION_BY_SLUG = new Map([
  ['indosiar', { name: 'Indosiar', key: 'indosiar' }],
  ['sctv', { name: 'SCTV', key: 'sctv' }],
  ['moji', { name: 'Moji', key: 'moji' }],
  ['inews', { name: 'iNews', key: 'inews' }],
  ['metrotv', { name: 'Metro TV', key: 'metrotv' }],
  ['tvone', { name: 'tvOne', key: 'tvone' }],
  ['rtv', { name: 'RTV', key: 'rtv' }],
  ['kompastv', { name: 'Kompas TV', key: 'kompastv' }],
  ['tvri', { name: 'TVRI', key: 'tvri' }],
  ['tvriworld', { name: 'TVRI World', key: 'tvriworld' }],
  ['tvrisport', { name: 'TVRI Sport', key: 'tvrisport' }],
  ['nusantaratv', { name: 'Nusantara TV', key: 'nusantaratv' }],
  ['garudatv', { name: 'Garuda TV', key: 'garudatv' }],
  ['beritasatu', { name: 'Berita Satu', key: 'beritasatu' }],
  ['sinpotv', { name: 'Sin Po TV', key: 'sinpotv' }],
  ['jtv', { name: 'JTV', key: 'jtv' }],
  ['jaktv', { name: 'JakTV', key: 'jaktv' }],
  ['balitv', { name: 'Bali TV', key: 'balitv' }],
  ['elshinta', { name: 'Elshinta TV', key: 'elshintatv' }],
  ['idx', { name: 'IDX Channel', key: 'idxchannel' }],
  ['btv', { name: 'BTV', key: 'btv' }],
  ['daaitv', { name: 'DAAI TV', key: 'daaitv' }],
  ['rodjatv', { name: 'Rodja TV', key: 'rodjatv' }],
  ['salamtv', { name: 'Salam TV', key: 'salamtv' }],
]);

function correctedStationName(rawName, stationName, provider) {
  const tag = /\(([^()]*)\)\s*$/.exec(String(rawName || ''))?.[1]?.trim() || '';
  const providerTag = provider === 'Oxygen' ? /^oxygen\b/i : /^dens(?:tv)?\b/i;
  return `${stationName} HD (${providerTag.test(tag) ? tag : provider})`;
}

function parsedWebUrl(value) {
  try {
    const parsed = new URL(value);
    return /^https?:$/.test(parsed.protocol) ? parsed : null;
  } catch { return null; }
}

function isDomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

const KNOWN_REGIONAL_HOSTS = new Map(Object.entries({
  'bandung.staratv.id': 'Stara TV Bandung',
  'jakarta.staratv.id': 'Stara TV Jakarta',
  'malang.staratv.id': 'Stara TV Malang',
  'bojonegoro.staratv.id': 'Stara TV Bojonegoro',
  'cianjur.staratv.id': 'Stara TV Cianjur',
  'parahyangan.staratv.id': 'Stara TV Parahyangan',
  'dhohotv.siar.us': 'Dhoho TV',
  'dutatv.siar.us': 'Duta TV',
  'live.efarinatv.com': 'Efarina TV',
  'inspiratv.siar.us': 'Inspira TV',
  'mgstv.siar.us': 'MGSTV',
  'saktitv.siar.us': 'Sakti TV',
  'tatv.siar.us': 'TATV',
  'stream.carubantv.id': 'Caruban TV',
  'tvku.tv': 'TVKU',
  'mui.siar.us': 'MUI TV',
}));

// Only specific, independently identifiable provider paths are corrected here.
// A name/EPG id supplied by a playlist alone does not prove what is on air.
const identityCache = new Map();
export function knownCatalogIdentity(rawUrl = '') {
  return memoValue(identityCache, String(rawUrl || ''), () => knownCatalogIdentityUncached(rawUrl));
}

function knownCatalogIdentityUncached(rawUrl = '') {
  const parsed = parsedWebUrl(rawUrl);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  if (KNOWN_REGIONAL_HOSTS.has(host)) return { name: KNOWN_REGIONAL_HOSTS.get(host), group: 'TV Indonesia' };
  if (host === 're1.siar.us' && pathname.startsWith('/madutv/')) return { name: 'Madu TV', group: 'TV Indonesia' };
  if (host === 'v2.siar.us' && pathname.startsWith('/radartasikmalaya/')) return { name: 'Radar Tasikmalaya TV', group: 'TV Indonesia' };
  if (host === 'dwamdstream103.akamaized.net' && pathname.includes('/dwstream103/')) return { name: 'DW Arabic', group: 'Berita' };
  if (host === 'zoomoo-samsungau.amagi.tv') return { name: 'ZooMoo (Australia)', group: 'Anak-anak' };
  if (host === 'amc-absolutereality-1-us.plex.wurl.tv') return { name: 'AMC Absolute Reality (US)', group: 'Hiburan' };
  if (host === 'amc-amcespanol-1-us.plex.wurl.tv') return { name: 'AMC en Español (US)', group: 'Hiburan' };
  if (host === 'ldsaaaaaa-timeline-samsung-uk-azlgu.amagi.tv') return { name: 'History Hit (UK)', group: 'Dokumenter' };
  if (host === 'ac-003.live.p7s1video.net' && pathname.includes('/dazn-fast-hd/')) return { name: 'DAZN FAST', group: 'Olahraga' };
  if (host === 'rmtv.akamaized.net' && pathname.includes('/rmtv-es-web/')) return { name: 'Real Madrid TV (Español)', group: 'Olahraga' };
  if (host === 'rmtv.akamaized.net' && pathname.includes('/rmtv-en-web/')) return { name: 'Real Madrid TV (English)', group: 'Olahraga' };
  if (host === 'dfr80qz435crc.cloudfront.net' && pathname.includes('/caze_tv_br/')) return { name: 'Cazé TV (Brasil)', group: 'Olahraga' };
  if (host === 'fsly.stream.peacocktv.com' && pathname.includes('/channel(usa-east)/')) return { name: 'USA Network (US)', group: 'Hiburan' };
  if (host === 'bein-xtra-bein.amagi.tv') return { name: 'beIN Sports XTRA', group: 'Olahraga' };
  if (host.endsWith('.akamaized.net') && /^qp-pldt-/.test(host)) {
    if (pathname.includes('/dr_spotv2hd')) return { name: 'SPOTV 2 (Philippines)', group: 'Olahraga' };
    if (pathname.includes('/dr_spotvhd')) return { name: 'SPOTV (Philippines)', group: 'Olahraga' };
  }
  if (host.endsWith('.aiv-cdn.net')) {
    const australiaFeeds = new Map([
      ['83536910d8034e9b9895a20fbe1c1687', 'beIN Sports 1 (Australia)'],
      ['83985c68e4174e90a58a1f2c024be4c9', 'beIN Sports 2 (Australia)'],
      ['18de6d3e65934f3a8de4358e69eab86c', 'beIN Sports 3 (Australia)'],
    ]);
    const feedId = /\/out\/v1\/([a-f0-9]{32})\//.exec(pathname)?.[1];
    if (australiaFeeds.has(feedId)) return { name: australiaFeeds.get(feedId), group: 'Olahraga' };
  }
  return null;
}

const stationIdentityCache = new Map();
export function resolveIndonesianStationIdentity(rawName = '', { tvgId = '', logoUrl = '', headers = {}, url = '' } = {}) {
  const key = [rawName, tvgId, logoUrl, url, headers?.referer || '', headers?.origin || '', headers?.['user-agent'] || ''].join('\u0000');
  return memoValue(stationIdentityCache, key, () => resolveIndonesianStationIdentityUncached(rawName, { tvgId, logoUrl, headers, url }));
}

function resolveIndonesianStationIdentityUncached(rawName = '', { tvgId = '', logoUrl = '', headers = {}, url = '' } = {}) {
  const corrected = knownCatalogIdentity(url);
  if (corrected) return corrected.name;
  const officialTvri = officialTvriName(rawName, url);
  if (officialTvri) return officialTvri;

  const source = parsedWebUrl(url);
  const sourceHost = source?.hostname.toLowerCase() || '';
  const oxygenMatch = isDomain(sourceHost, 'mm.oxygen.id') ? /^\/hls\/([a-z0-9_-]+)\//i.exec(source.pathname) : null;
  if (oxygenMatch?.[1]) {
    const knownOxygen = OXYGEN_STATION_BY_SLUG.get(oxygenMatch[1].toLowerCase());
    if (knownOxygen) {
      const currentKey = canonicalChannelBaseKey(rawName);
      if (!currentKey || /^channel\d+$/i.test(currentKey) || currentKey !== knownOxygen.key) {
        return correctedStationName(rawName, knownOxygen.name, 'Oxygen');
      }
    }
  }

  const densHosts = ['op-flashcon-digdayahd-1.dens.tv', 'op-group1-densxvisionhd-1.dens.tv'];
  const densMatch = densHosts.includes(sourceHost) ? /^\/([hs]\/[hs]\d+)\//i.exec(source.pathname) : null;
  if (densMatch?.[1]) {
    const knownDens = DENSTV_HD_STATION_BY_PATH.get(densMatch[1].toLowerCase());
    if (knownDens) {
      const currentKey = canonicalChannelBaseKey(rawName);
      if (!currentKey || /^channel\d+$/i.test(currentKey) || currentKey !== knownDens.key) {
        return correctedStationName(rawName, knownDens.name, 'DensTV');
      }
    }
  }

  const cleanIdMatch = /^(\d{3,5})(?:-\1)?$/.exec(String(tvgId || '').trim());
  const logo = parsedWebUrl(logoUrl);
  const logoIdMatch = logo && isDomain(logo.hostname.toLowerCase(), 'vidiocdn.com')
    ? /\/livestreaming\/(?:square_)?image\/(\d{3,5})\//i.exec(logo.pathname)
    : null;
  const stationId = logoIdMatch?.[1] || cleanIdMatch?.[1] || '';
  const stationName = stationId ? VIDIO_STATION_BY_ID.get(stationId) : '';
  if (!stationName) return rawName;

  // Numeric EPG identifiers are not globally unique. Only interpret these as
  // Vidio IDs when a genuine Vidio host is present; a generic "Nasional"
  // playlist group or a URL containing the text "vidio" is not evidence.
  const isVidioHost = value => {
    const host = parsedWebUrl(value)?.hostname.toLowerCase() || '';
    return isDomain(host, 'vidio.com') || isDomain(host, 'vidiocdn.com');
  };
  if (!logoIdMatch && ![logoUrl, headers?.referer, headers?.origin, url].some(isVidioHost)) return rawName;

  const trimmed = String(rawName || '').trim();
  const normStation = stationName.toLowerCase().replace(/\s+/g, '');
  const normRaw = trimmed.toLowerCase().replace(/\s+/g, '');
  if (normRaw.includes(normStation)) return trimmed;
  if (!trimmed || /^channel\s+\d+$/i.test(trimmed)) return stationName;
  // Keep a programme title for display, but do not attach the name of another
  // known station to this one. Canonical grouping treats unverified titles
  // conservatively rather than assuming everything after a dot is a programme.
  const rawKey = canonicalChannelBaseKey(trimmed);
  if ([...VIDIO_STATION_BY_ID.values()].some(name => canonicalChannelBaseKey(name) === rawKey)) return stationName;
  return `${stationName} · ${trimmed}`;
}

// Provider, availability and quality tags may describe the same station, but
// a region or channel name inside brackets is part of its identity. Removing
// every bracket used to combine e.g. TVRI (Jawa Tengah) with TVRI Nasional.
function groupingQualifier(value) {
  return /^(?:\d{3,4}[pi]|4k|uhd|fhd|hd|sd|live|publik|not\s*24\s*\/\s*7|geo[ -]?blocked|(?:server|backup|cadangan|alt(?:ernatif)?)(?:\s*\d+)?|oxygen(?:\s*(?:tv|reg\s*\d+[a-z-]*|\d+))*|dens(?:tv)?(?:\s*\d+)?|dns|astatv|siar|vidio|vision\s*plus|r\+|v\+|rctiplus|indihome|useetv)$/i.test(value.trim());
}

const baseKeyCache = new Map();
export function canonicalChannelBaseKey(name = '') {
  return memoValue(baseKeyCache, String(name || ''), () => canonicalChannelBaseKeyUncached(name));
}

function canonicalChannelBaseKeyUncached(name = '') {
  return String(name || '')
    .replace(/\s*[·|]\s*(?:bone\s*tv|geulis\s*tv|goblog\s*tv|tivora|ott\s*navigator).*$/i, '')
    .toLowerCase()
    .replace(/^\s*\d{1,4}\s*[._:-]\s*/g, '')
    .replace(/\[([^\]]*)\]|\(([^)]*)\)/g, (_match, bracket, paren) => {
      const value = bracket ?? paren ?? '';
      return groupingQualifier(value) ? ' ' : ` ${value} `;
    })
    .replace(/\btvri\s+nasional\b/gi, 'tvri')
    .replace(/\btvri\s+(?:jateng|central\s+java)\b/gi, 'tvri jawa tengah')
    .replace(/\btvri\s+(?:jabar|west\s+java)\b/gi, 'tvri jawa barat')
    .replace(/\btvri\s+(?:jatim|east\s+java)\b/gi, 'tvri jawa timur')
    .replace(/\bcnn\s+indonesia\b/gi, 'cnnindonesia')
    .replace(/\bcnbc\s+indonesia\b/gi, 'cnbcindonesia')
    .replace(/\bmoji\s+tv\b/gi, 'moji')
    .replace(/\bjtv\s+(?:surabaya|jawa\s+timur)\b/gi, 'jtv')
    .replace(/\btv\s*mu\s+muhammadiyah\b/gi, 'tvmu')
    .replace(/\bmagna(?:\s+channel)?\b/gi, 'magnachannel')
    .replace(/(?:^|\s)(?:v\+|r\+)(?=\s|$)/gi, ' ')
    .replace(/\b(hd|fhd|sd|uhd|4k|\d{3,4}[pi]|alt|backup|cadangan|vidio|vision\s*plus|vision|fmx(?:\s*\d+)?|indi|indihome|maxstream|(?:denstv|dens|dns)(?:\s*\d+)?|oxygen(?:\s*tv)?(?:\s*\d+)?|astatv|rctiplus|indovision|cubmu|useetv|shield\s*\d*|server\s*\d*)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

// Fingerprints keep the audit registry small and avoid duplicating playlist URLs
// and their query strings. The length is included to reduce hash collisions.
export function catalogConflictFingerprint(url = '') {
  const value = String(url || '');
  return `${stableId(value)}:${value.length}`;
}

const quarantineCache = new Map();
export function isQuarantinedStreamUrl(rawUrl = '') {
  return memoValue(quarantineCache, String(rawUrl || ''), () => isQuarantinedStreamUrlUncached(rawUrl));
}

function isQuarantinedStreamUrlUncached(rawUrl = '') {
  const parsed = parsedWebUrl(rawUrl);
  if (!parsed) return true;
  return isKnownMisleadingStreamUrl(parsed.href) || BUNDLED_IDENTITY_CONFLICTS.has(catalogConflictFingerprint(parsed.href));
}

const FLAG_BASE = 0x1f1e6;
const REGION_WORDS = [
  ['au', /\b(?:australia|australian|aus|au)\b/i],
  ['id', /\b(?:indonesia|indonesian)\b/i],
  ['ph', /\b(?:philippines|philippine|ph)\b/i],
  ['sg', /\b(?:singapore|singapura|sg)\b/i],
  ['my', /\b(?:malaysia|malaysian)\b/i],
  ['us', /\b(?:united\s+states|usa|us)\b/i],
  ['gb', /\b(?:united\s+kingdom|britain|uk)\b/i],
  ['fr', /\b(?:france|french)\b/i],
  ['br', /\b(?:brasil|brazil|brazilian)\b/i],
];

// Explicit country indicators are kept even though display-name normalization
// drops emoji. Never infer region from tvg-id: several playlists use Indonesian
// ids on Australian and other foreign feeds.
export function channelRegion(channel = {}) {
  const regions = new Set();
  const name = String(channel.name || '');
  const points = [...name];
  for (let i = 0; i < points.length - 1; i++) {
    const first = points[i].codePointAt(0) - FLAG_BASE;
    const second = points[i + 1].codePointAt(0) - FLAG_BASE;
    if (first >= 0 && first < 26 && second >= 0 && second < 26) {
      const country = String.fromCharCode(97 + first, 97 + second);
      regions.add(country === 'uk' ? 'gb' : country);
      i++;
    }
  }
  for (const [region, re] of REGION_WORDS) if (re.test(name)) regions.add(region);
  const parsed = parsedWebUrl(channel.url);
  const host = parsed?.hostname.toLowerCase() || '';
  const path = parsed?.pathname.toLowerCase() || '';
  if ((host.endsWith('.aiv-cdn.net') && /\/(?:syd|mel)-nitro\//.test(path)) || /(?:samsungau|australia)/.test(host)) regions.add('au');
  if (/^qp-pldt-/.test(host)) regions.add('ph');
  if (isDomain(host, 'laotv.la')) regions.add('la');
  if (isDomain(host, 'unifi.com.my') || /unifi-live/.test(host)) regions.add('my');
  if (path.includes('/starhub/')) regions.add('sg');
  if (regions.size > 1) return 'conflict';
  return [...regions][0] || '';
}

// Compare labels on the *same URL* without treating an absent country tag or
// a repeated station name as contradictory. This is not used for failover
// across different URLs, where region and qualifiers must remain stricter.
export function duplicateIdentityKey(channel = {}) {
  let name = String(channel.name || '');
  name = name.replace(/\s*[([]\s*(?:indonesia|australia|philippines|singapore|malaysia|united\s*states|usa|us|united\s*kingdom|uk|canada|japan|thailand|france|brasil|brazil)\s*[)\]]/gi, ' ');
  name = name.replace(/\s*\(([^()]*)\)/g, (whole, inner, offset, text) => {
    const preceding = text.slice(0, offset).trim();
    return preceding && canonicalChannelBaseKey(preceding) === canonicalChannelBaseKey(inner) ? ' ' : whole;
  });
  name = name.replace(/\s*[([]\s*(?:feed|stream|imt)\s*[)\]]/gi, ' ')
    .replace(/(?:_mpd|\s+imt)$/i, ' ')
    .replace(/\btvmuh\b/gi, 'tvmu');
  let key = canonicalChannelBaseKey(name);
  // A final "TV" is an ordinary station-name suffix, but keep short names
  // such as RTV and ATV intact and keep all meaningful regional suffixes.
  if (key.length >= 6 && key.endsWith('tv')) key = key.slice(0, -2);
  return key;
}

export function duplicateChannelsConflict(first, second) {
  const a = channelRegion(first);
  const b = channelRegion(second);
  if (a === 'conflict' || b === 'conflict' || (a && b && a !== b)) return true;
  const key = duplicateIdentityKey(first);
  const otherKey = duplicateIdentityKey(second);
  if (!key || !otherKey) {
    const aName = String(first?.name || '').trim().toLocaleLowerCase();
    const bName = String(second?.name || '').trim().toLocaleLowerCase();
    return !aName || aName !== bName;
  }
  return key !== otherKey;
}

const REGION_SENSITIVE_STATION_RE = /^(?:beinsports|spotv|espn|foxsports|skysports|premiersports|hbo|cnn|discovery|history|nickelodeon)/i;

export function canFailoverBetweenChannels(first, second) {
  if (!first || !second || first.id === second.id || isQuarantinedStreamUrl(first.url) || isQuarantinedStreamUrl(second.url)) return false;
  // Dua listing pertandingan yang sama (Server 1..N, Nhà Đài N, host berbeda)
  // adalah siaran yang sama: boleh saling menggantikan. Pertandingan berbeda
  // tetap ditolak, jadi label stasiun tidak tercampur.
  const sameFixture = (isLiveEventChannel(first) || isLiveEventChannel(second)) && sameLiveEventBroadcast(first, second);
  const key = canonicalChannelBaseKey(first.name);
  if (!sameFixture && (key.length < 2 || key !== canonicalChannelBaseKey(second.name))) return false;
  if (!sameFixture && (isLiveEventChannel(first) || isLiveEventChannel(second)) && /\b(?:vs\.?|versus)\b/i.test(`${first.name || ''} ${second.name || ''}`)) return false;
  const a = channelRegion(first);
  const b = channelRegion(second);
  if (a === 'conflict' || b === 'conflict') return false;
  if (a || b) return Boolean(a && b && a === b);
  // Region-sensitive brands can have different schedules under identical names.
  if (REGION_SENSITIVE_STATION_RE.test(key)) return false;
  return true;
}

export function hasReliablePlaylistEventWindow(channel, now = Date.now()) {
  const start = Number(channel?.eventStart) * 1000;
  const end = Number(channel?.eventEnd) * 1000;
  return Number.isFinite(start) && Number.isFinite(end) && start > 1_000_000_000_000
    && end > start && end - start <= 24 * 60 * 60 * 1000 && end > now;
}

// The community feed uses [DD/MM HH:MM WIB] but supplies neither a year nor
// an end time. Use it only as an attributed, tentative listing, never as an
// EPG window or evidence that the match is actually live. Bound both the
// fetched copy's age and how far the undated-year listing can be displayed.
export function isRecentCommunityEventListing(channel, now = Date.now()) {
  if (!isCommunityEventSource(channel?.sourceUrl) || !isLiveEventChannel(channel)) return false;
  if (!/\b(?:vs\.?|versus)\b/i.test(String(channel.name || ''))) return false;
  const fetchedAt = Number(channel.sourceUpdatedAt);
  if (!Number.isFinite(now) || !Number.isFinite(fetchedAt) || fetchedAt <= 0
    || fetchedAt > now + 60_000 || now - fetchedAt > 15 * 60_000) return false;
  const match = /^\s*\[(\d{1,2})\/(\d{1,2})\s+(\d{1,2})[:.](\d{2})\s+WIB\]/i.exec(channel.name || '');
  if (!match) return false;
  const [, dayText, monthText, hourText, minuteText] = match;
  const day = Number(dayText), month = Number(monthText), hour = Number(hourText), minute = Number(minuteText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return false;
  const referenceYear = new Date(fetchedAt + 7 * 3600_000).getUTCFullYear();
  return [referenceYear - 1, referenceYear, referenceYear + 1].some(year => {
    if (year < 2000 || year > 2100) return false;
    const local = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (local.getUTCFullYear() !== year || local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) return false;
    const kickoff = local.getTime() - 7 * 3600_000;
    // This is only a display limit, not an asserted match end time.
    return kickoff > now - 4 * 3600_000 && kickoff <= now + 3 * 24 * 3600_000;
  });
}

// Event stream URLs are often reused for unrelated matches. Separate their
// favorites/history/health identity from the URL-based identity of a station
// or an earlier fixture, while still comparing shared URLs during deduplication.
export function communityEventChannelId(channel) {
  const name = String(channel?.name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return `ch-event-${stableId(`${channel?.url || ''}\n${channel?.tvgId || ''}\n${name}`)}`;
}

// Do not persist credentials, signed URLs, DRM directives, custom request
// headers or tracking images from this automatically loaded third-party feed.
export function curateCommunityEventChannels(channels = []) {
  return channels.filter(channel => {
    if (!channel || channel.identityConflict || channel.drm || Object.keys(channel.headers || {}).length
      || !isLiveEventChannel(channel) || !isCleanStaticStreamUrl(channel.url)
      || isQuarantinedStreamUrl(channel.url)) return false;
    try {
      const url = new URL(channel.url);
      return !url.username && !url.password && !url.search && !url.hash
        && url.hostname.includes('.') && !/(?:^|\.)(?:localhost|local|internal)$/i.test(url.hostname);
    } catch { return false; }
  }).map(({ eventStart, eventEnd, ...channel }) => ({
    ...channel, logo: '', logoUrl: '', providerTag: '', headers: {},
  }));
}

// This feed drops the date when it changes UPCOMING to LIVE. Keep the exact
// date from a recent preceding listing only when the match ID, teams, server
// and URL all agree. It remains a tentative listing, not proof of a live game.
export function carryForwardCommunityEventDates(next, previous, now = Date.now()) {
  if (!isCommunityEventSource(next?.url) || !isCommunityEventSource(previous?.url)) return next;
  const datedPrefix = /^\s*\[(\d{1,2}\/\d{1,2}\s+\d{1,2}[:.]\d{2}\s+WIB)\]\s*/i;
  const cleanName = name => String(name || '').replace(datedPrefix, '')
    .replace(/\s*\(LIVE(?:\s*\[[^\]]{0,50}\])?\)/ig, '')
    .replace(/\s+/g, ' ').trim();
  const prior = new Map();
  for (const channel of previous.channels || []) {
    if (!channel.tvgId || !datedPrefix.test(channel.name || '')) continue;
    if (!isRecentCommunityEventListing({ ...channel, sourceUrl: previous.url, sourceUpdatedAt: previous.updatedAt }, now)) continue;
    prior.set(`${channel.tvgId}\n${channel.url}`, channel);
  }
  const channels = (next.channels || []).map(channel => {
    if (datedPrefix.test(channel.name || '') || !/^\s*LIVE\s*\|/i.test(channel.group || '') || !channel.tvgId) return channel;
    const old = prior.get(`${channel.tvgId}\n${channel.url}`);
    if (!old || cleanName(old.name).toLocaleLowerCase() !== cleanName(channel.name).toLocaleLowerCase()) return channel;
    const prefix = datedPrefix.exec(old.name)?.[0] || '';
    return { ...channel, name: `${prefix}${cleanName(channel.name)}` };
  });
  return { ...next, channels };
}

export function isUnverifiableEventListing(channel, now = Date.now()) {
  if (!isLiveEventChannel(channel)) return false;
  if (isCommunityEventSource(channel.sourceUrl)) return !isRecentCommunityEventListing(channel, now);
  const name = String(channel.name || '');
  const group = String(channel.group || '');
  const looksLikeSpecificEvent = /\b(?:vs\.?|versus)\b/i.test(name)
    || /^\s*\[(?:nfl|nba|nhl|mlb|ufc|mma)\]\s+.+\s+(?:at|@)\s+.+/i.test(name)
    || /\b(?:world\s*cup|asian\s*games|olympics?)\s+20\d{2}\b/i.test(name)
    || /^\s*\[?\d{1,2}[\/.]\d{1,2}(?:\s|\])/i.test(name)
    || /^\s*\d{1,2}[:.]\d{2}\s+\d{1,2}[\/.]\d{1,2}\b/i.test(name)
    || /\bupcoming\b/i.test(group);
  // Listing bawaan katalog boleh tampil bila labelnya memuat tanggal kickoff
  // yang masih masuk jendela aman (± beberapa jam s/d sepekan). Jadwal lama
  // dan tanggal mustahil tetap disembunyikan.
  return looksLikeSpecificEvent && !hasReliablePlaylistEventWindow(channel, now) && !isTentativeListingInRange(channel, now);
}

export function parseClearKeyValue(rawValue, licenseType = '') {
  const raw = String(rawValue || '').trim();
  if (!raw) return null;
  const pipeIdx = raw.indexOf('|');
  const value = (pipeIdx >= 0 ? raw.slice(0, pipeIdx) : raw).trim();
  const isWidevine = /widevine|playready/i.test(licenseType);

  if (/^https?:\/\//i.test(value)) {
    const valid = webUrl(value);
    if (!valid) return null;
    return isWidevine
      ? { type: 'widevine', widevineServer: valid }
      : { type: 'clearkey', licenseServer: valid };
  }

  let jsonCandidate = '';
  const dataJsonMatch = /^data:[^,]*;base64,([A-Za-z0-9+/=_-]+)$/i.exec(value);
  if (dataJsonMatch?.[1]) {
    jsonCandidate = decodeBase64Utf8(dataJsonMatch[1]).trim();
  } else if (value.startsWith('{')) {
    jsonCandidate = value;
  } else if (/^[A-Za-z0-9+/=_-]{20,}$/.test(value) && !value.includes(':')) {
    jsonCandidate = decodeBase64Utf8(value).trim();
  }
  if (jsonCandidate.startsWith('{')) {
    try {
      const parsed = JSON.parse(jsonCandidate);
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
    const cleanKid = rawKid.trim().replace(/-/g, '');
    const cleanKey = rawKey.trim().replace(/-/g, '');
    const kid = /^[0-9a-f]{16,64}$/i.test(cleanKid) ? cleanKid.toLowerCase() : base64UrlToHex(rawKid.trim());
    const key = /^[0-9a-f]{16,64}$/i.test(cleanKey) ? cleanKey.toLowerCase() : base64UrlToHex(rawKey.trim());
    if (/^[0-9a-f]{16,64}$/.test(kid) && /^[0-9a-f]{16,64}$/.test(key)) clearKeys[kid] = key;
  }
  return Object.keys(clearKeys).length ? { type: 'clearkey', clearKeys } : null;
}

function assignHeaderKey(headers, rawKey, rawValue) {
  const key = String(rawKey || '').trim().toLowerCase();
  const value = String(rawValue || '').trim();
  if (!value || value.length > 2048 || /[\r\n\0]/.test(value)) return;
  if (key === 'user-agent' || key === 'http-user-agent' || key === 'useragent' || key === 'tvg-ua') headers['user-agent'] = value;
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
  const text = unwrapPlaylistPayload(input);
  if (!text || isRecognizedPlaylist(text)) return null;
  if (/^https?:\/\/\S+$/i.test(text)) return webUrl(text, baseUrl);
  const metaMatch = /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)["']/i.exec(text)
    || /<meta[^>]+content=["'][^"']*url=([^"'>\s]+)["'][^>]+http-equiv=["']?refresh["']?/i.exec(text);
  if (metaMatch?.[1]) return webUrl(metaMatch[1].replace(/&amp;/g, '&'), baseUrl);
  const jsMatch = /(?:window\.)?location(?:\.href|\.replace)?\s*(?:=|\()\s*["'](https?:\/\/[^"']+)["']/i.exec(text);
  if (jsMatch?.[1]) return webUrl(jsMatch[1], baseUrl);
  return null;
}

export function extractNestedPlaylistUrls(input, baseUrl) {
  const text = unwrapPlaylistPayload(input);
  if (!text || !/type\s*=\s*["']?playlist["']?/i.test(text)) return [];
  const urls = [];
  let expectPlaylistUrl = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('#EXTINF:')) {
      expectPlaylistUrl = /\btype\s*=\s*["']?playlist["']?/i.test(line);
      continue;
    }
    if (line.startsWith('#')) continue;
    if (expectPlaylistUrl) {
      const resolved = webUrl(line.split('|')[0].trim(), baseUrl);
      if (resolved && !urls.includes(resolved)) urls.push(resolved);
      expectPlaylistUrl = false;
    }
  }
  return urls;
}

function parseJsonPlaylist(text, { baseUrl, maxChannels = 15000, deduplicate = true } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed?.channels || parsed?.streams || parsed?.list || parsed?.data || null);
  if (!Array.isArray(list)) return null;

  const channels = [];
  const seen = new Map();
  let skipped = 0;

  for (const item of list) {
    if (!item || typeof item !== 'object') { skipped++; continue; }
    const rawLine = String(item.url || item.stream || item.stream_url || item.file || item.link || '').trim();
    if (!rawLine) { skipped++; continue; }
    const pipeIndex = rawLine.indexOf('|');
    const rawUrl = pipeIndex >= 0 ? rawLine.slice(0, pipeIndex) : rawLine;
    const inlineHeaders = pipeIndex >= 0 ? rawLine.slice(pipeIndex + 1) : '';
    const url = webUrl(rawUrl.trim(), baseUrl);
    if (!url) { skipped++; continue; }

    const headers = {};
    if (item.headers && typeof item.headers === 'object') {
      for (const [k, v] of Object.entries(item.headers)) assignHeaderKey(headers, k, v);
    }
    assignHeaderKey(headers, 'user-agent', item.userAgent || item['user-agent'] || item.ua || '');
    assignHeaderKey(headers, 'referer', item.referer || item.referrer || '');
    assignHeaderKey(headers, 'origin', item.origin || '');
    if (inlineHeaders) parsePipeHeaders(inlineHeaders, headers);

    const rawName = String(item.name || item.title || item.channel || `Channel ${channels.length + 1}`).trim().slice(0, 200);
    const channelGroup = String(item.group || item.category || item['group-title'] || '').trim();
    const logoRaw = String(item.logo || item.icon || item['tvg-logo'] || '').trim();
    const name = resolveIndonesianStationIdentity(rawName, {
      tvgId: String(item.tvgId || item['tvg-id'] || item.id || ''),
      logoUrl: logoRaw,
      groupTitle: channelGroup,
      headers,
      url,
    });
    const quality = /\b(4K|UHD|2160p)\b/i.test(name) ? '4K' : /\b(FHD|1080p)\b/i.test(name) ? 'FHD' : /HD\b|720p/i.test(name) ? 'HD' : /\bSD\b|480p/i.test(name) ? 'SD' : '';

    let drm = null;
    if (item.drm && typeof item.drm === 'object') {
      drm = item.drm;
    } else if (item.license_key || item.clearkey || item.key) {
      drm = parseClearKeyValue(item.license_key || item.clearkey || item.key, item.license_type || '');
    }

    const explicitType = String(item.streamKind || item.type || item.manifest_type || '').toLowerCase();
    const detectedKind = /mpd|dash/.test(explicitType)
      ? 'dash'
      : /hls|m3u8/.test(explicitType)
        ? 'hls'
        : (/\.mpd(?:\?|$)/i.test(url) || (drm && !/\.m3u8(?:\?|$)/i.test(url)) ? 'dash' : '');

    const knownIdentity = knownCatalogIdentity(url);
    const safeGroup = knownIdentity?.group || channelGroup;
    const entry = {
      id: `ch-${stableId(url)}`,
      name,
      url,
      logo: !knownIdentity && logoRaw && webUrl(logoRaw, baseUrl) ? webUrl(logoRaw, baseUrl) : '',
      tvgId: knownIdentity ? '' : String(item.tvgId || item['tvg-id'] || item.id || ''),
      group: safeGroup,
      category: inferCategory(name, safeGroup),
      quality,
      headers,
      number: channels.length + 1,
    };
    if (detectedKind) entry.streamKind = detectedKind;
    if (drm) entry.drm = drm;
    if (deduplicate && seen.has(url)) {
      const previous = seen.get(url);
      if (previous.some(item => duplicateChannelsConflict(item, entry))) previous[0].identityConflict = true;
      previous.push(entry);
      continue;
    }
    seen.set(url, [entry]);
    channels.push(entry);
    if (channels.length >= maxChannels) break;
  }

  if (!channels.length) return null;
  return { channels, skipped, isStream: false };
}

export function parseM3U(input, { baseUrl, title = 'Siaran langsung', maxChannels = 15000, deduplicate = true } = {}) {
  const text = unwrapPlaylistPayload(input);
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
  if (/^[\[{]/.test(text)) {
    const jsonResult = parseJsonPlaylist(text, { baseUrl, maxChannels, deduplicate });
    if (jsonResult) return jsonResult;
  }
  if (/^\s*</.test(text) || !/^#EXTM3U|^#EXTINF|^#KODIPROP|^#EXTVLCOPT|^#EXTGRP/m.test(text)) {
    throw new Error('Sumber ini bukan playlist M3U/M3U8 yang valid. Pastikan URL mengarah ke file playlist, bukan halaman web.');
  }
  const hasIptvChannelMetadata = /(?:group-title|tvg-id|tvg-logo|tvg-name)\s*=|^#KODIPROP:|^#EXTVLCOPT:/im.test(text);
  if (!hasIptvChannelMetadata && /^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|VERSION|MEDIA):/m.test(text)) {
    if (!baseUrl) throw new Error('Ini adalah manifest siaran HLS. Tambahkan URL aslinya agar segmen video dapat ditemukan.');
    return {
      channels: [{ id: `ch-${stableId(baseUrl)}`, name: title, url: baseUrl, logo: '', tvgId: '', category: inferCategory(title), group: '', quality: '', headers: {}, number: 1 }],
      skipped: 0, isStream: true,
    };
  }

  const channels = [];
  const seen = new Map();
  let info = null;
  let group = '';
  let headers = {};
  let streamKind = '';
  let licenseType = '';
  let rawLicenseKey = '';
  let drm = null;
  let skipped = 0;

  const resetEntry = () => {
    info = null;
    group = '';
    headers = {};
    streamKind = '';
    licenseType = '';
    rawLicenseKey = '';
    drm = null;
  };

  const normalizedLines = text
    .replace(/(?<=\S)[ \t]+(?=#(?:EXTINF|EXTVLCOPT|KODIPROP|EXTHTTP|EXTGRP)[:\s])/gi, '\n')
    .split(/\r?\n/);

  for (const raw of normalizedLines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const [meta, name] = splitInfo(line);
      info = { ...attributes(meta), name };
      assignHeaderKey(headers, 'user-agent', info['http-user-agent'] || info['user-agent'] || info['tvg-ua'] || info.useragent || '');
      assignHeaderKey(headers, 'referer', info['http-referrer'] || info['http-referer'] || info.referer || info.referrer || '');
      assignHeaderKey(headers, 'origin', info['http-origin'] || info.origin || '');
      continue;
    }
    if (line.startsWith('#EXTGRP:')) { group = line.slice(8).trim(); continue; }
    if (line.startsWith('#EXTVLCOPT:')) {
      const vlcMatch = /^([a-zA-Z0-9._-]+)\s*[=:](.*)$/.exec(line.slice(11).trim());
      if (vlcMatch) assignHeaderKey(headers, vlcMatch[1], vlcMatch[2]);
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
        else if (key.endsWith('manifest_type') && /hls|m3u8/i.test(value)) streamKind = 'hls';
        else if (key.endsWith('license_type')) {
          licenseType = value;
          if (rawLicenseKey) {
            const parsedDrm = parseClearKeyValue(rawLicenseKey, licenseType);
            if (parsedDrm) drm = { ...(drm || {}), ...parsedDrm };
          }
        } else if (key.endsWith('license_key')) {
          rawLicenseKey = value;
          const pipeIdx = value.indexOf('|');
          if (pipeIdx >= 0) parsePipeHeaders(value.slice(pipeIdx + 1), headers);
          const parsedDrm = parseClearKeyValue(value, licenseType);
          if (parsedDrm) drm = { ...(drm || {}), ...parsedDrm };
        } else if (key.endsWith('stream_headers') || key.endsWith('manifest_headers')) {
          parsePipeHeaders(value, headers);
        }
      }
      continue;
    }
    if (line.startsWith('#') || line.startsWith('//')) continue;

    if (String(info?.type || '').toLowerCase() === 'playlist') {
      resetEntry();
      continue;
    }

    const pipeIndex = line.indexOf('|');
    // Sebagian playlist menempelkan tanda baca setelah URL, tetapi ada pula URL
    // sah yang memang berakhir dengan ")", mis. .../manifest(format=m3u8-cmaf).
    // Jadi hanya kurung penutup yang tidak berpasangan yang dibuang.
    const rawUrl = stripUnbalancedTrailingParens((pipeIndex >= 0 ? line.slice(0, pipeIndex) : line).trim());
    const inlineHeaders = pipeIndex >= 0 ? line.slice(pipeIndex + 1) : '';
    const url = webUrl(rawUrl, baseUrl);
    if (!url) { skipped++; resetEntry(); continue; }
    if (inlineHeaders) parsePipeHeaders(inlineHeaders, headers);

    const rawName = info?.name || info?.['tvg-name'] || deriveNameFromLogoUrl(info?.['tvg-logo']) || `Channel ${channels.length + 1}`;
    const cleanedRawName = rawName
      .replace(/^[,;]+\s*/, '')
      .replace(/^\d{2,4}\.\s*(?=[A-Za-z])/u, '')
      .trim();
    const baseName = (!cleanedRawName.includes('(') ? cleanedRawName.replace(/\)+$/, '').trim() : cleanedRawName) || `Channel ${channels.length + 1}`;
    const channelGroup = info?.['group-title'] || group;
    const resolvedLogo = webUrl(info?.['tvg-logo'] || '', baseUrl) && info?.['tvg-logo'] ? webUrl(info['tvg-logo'], baseUrl) : '';
    const name = resolveIndonesianStationIdentity(baseName, {
      tvgId: info?.['tvg-id'] || '',
      logoUrl: resolvedLogo,
      groupTitle: channelGroup,
      headers,
      url,
    });
    const quality = /\b(4K|UHD|2160p)\b/i.test(name) ? '4K' : /\b(FHD|1080p)\b/i.test(name) ? 'FHD' : /HD\b|720p/i.test(name) ? 'HD' : /\bSD\b|480p/i.test(name) ? 'SD' : '';
    const isExplicitHlsUrl = /\.m3u8(?:\?|$)|[?&](?:extension|type|ext)=(?:m3u8|hls)\b/i.test(url);
    const detectedKind = streamKind
      || (/\.mpd(?:\?|$)|[?&](?:extension|type|ext)=(?:mpd|dash)\b/i.test(url) ? 'dash' : '')
      || (isExplicitHlsUrl ? 'hls' : '')
      || (drm && !isExplicitHlsUrl ? 'dash' : '');
    const startSec = Number(info?.['tvg-start']);
    const endSec = Number(info?.['tvg-expire'] || info?.['tvg-end']);
    const knownIdentity = knownCatalogIdentity(url);
    const safeGroup = knownIdentity?.group || channelGroup;
    const entry = {
      id: `ch-${stableId(url)}`,
      name: name.trim().slice(0, 200),
      url,
      logo: knownIdentity ? '' : resolvedLogo,
      tvgId: knownIdentity ? '' : (info?.['tvg-id'] || ''),
      group: safeGroup || '',
      category: inferCategory(name, safeGroup, url),
      quality,
      headers: { ...headers },
      number: channels.length + 1,
    };
    if (!knownIdentity && Number.isFinite(startSec) && startSec > 0) entry.eventStart = startSec;
    if (!knownIdentity && Number.isFinite(endSec) && endSec > 0) entry.eventEnd = endSec;
    if (info?.['data-source']) entry.providerTag = String(info['data-source']).trim().slice(0, 40);
    if (detectedKind) entry.streamKind = detectedKind;
    if (drm) entry.drm = drm;
    if (deduplicate && seen.has(url)) {
      const previous = seen.get(url);
      if (previous.some(item => duplicateChannelsConflict(item, entry))) previous[0].identityConflict = true;
      previous.push(entry);
      resetEntry();
      continue;
    }
    seen.set(url, [entry]);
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
