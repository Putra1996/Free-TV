// Identitas acara/pertandingan untuk hub Live Event.
//
// Tiga hal yang dikerjakan modul ini:
// 1. Membaca waktu kickoff dari label listing playlist ("[07/12 20:45 WIB]",
//    "01:00 26/07") tanpa mengarang tahun, lalu membatasinya ke jendela aman.
// 2. Menyatukan beberapa server dari pertandingan yang SAMA (Server 1..4,
//    Nhà Đài 1..2, host berbeda) supaya bisa saling menggantikan saat satu
//    server mati.
// 3. Menandai kompetisi (voli Korea, badminton, timnas, UCL, EPL, MLS, Liga
//    Arab, …) agar hub Live Event bisa difilter per kompetisi.
//
// Semua fungsi murni: tidak menyentuh DOM, jaringan, atau waktu global selain
// lewat parameter `now`.

const MS_MINUTE = 60_000;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;

// Listing hanya ditampilkan bila kickoff-nya masuk akal: sudah lewat maksimal
// beberapa jam (masih mungkin berjalan) sampai sepekan ke depan.
export const EVENT_WINDOW = Object.freeze({
  pastMs: 7 * MS_HOUR,
  futureMs: 7 * MS_DAY,
  durationMs: 3 * MS_HOUR,
});

const SERVER_MARKER_RE = /\(\s*(?:server|srv|sumber|link|mirror|alt|backup|cadangan|nhà\s*đài|nha\s*dai|nhà\s*đài\s*số)\s*\d*\s*\)|\b(?:server|srv|mirror|link)\s*#?\d+\b/gi;
const BRACKET_TIME_RE = /^\s*\[(\d{1,2})\/(\d{1,2})\s+(\d{1,2})[:.](\d{2})(?:\s*WIB)?\]\s*/i;
const PREFIX_TIME_RE = /^\s*(\d{1,2})[:.](\d{2})\s+(\d{1,2})\/(\d{1,2})\b\s*/i;
const SUFFIX_TIME_RE = /\|\s*(\d{1,2})[:.](\d{2})\s+(\d{1,2})\/(\d{1,2})\b/i;
const INLINE_WIB_TIME_RE = /\b(?:JAM|PUKUL)\s*(\d{1,2})[:.](\d{2})\s*WIB\b/i;

function normalizeText(value = '') {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

function validDateParts(day, month, hour, minute) {
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12 && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59)) return false;
  // Tolak tanggal mustahil seperti 30/02: Date akan menggesernya ke Maret.
  const probe = new Date(Date.UTC(2024, month - 1, day));
  return probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

// Pilih tahun terdekat dari `now` agar listing "01/01" di akhir Desember tidak
// melompat setahun. Hasil tetap harus tanggal yang benar-benar ada.
function nearestYearDate(day, month, hour, minute, now) {
  const reference = new Date(now);
  const year = reference.getUTCFullYear();
  let best = null;
  for (const candidate of [year - 1, year, year + 1]) {
    const time = Date.UTC(candidate, month - 1, day, hour, minute) - 7 * MS_HOUR; // WIB
    const check = new Date(Date.UTC(candidate, month - 1, day, hour, minute));
    if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) continue;
    if (best === null || Math.abs(time - now) < Math.abs(best - now)) best = time;
  }
  return best;
}

export function parseEventListingTime(name = '') {
  const text = String(name || '');
  let match = BRACKET_TIME_RE.exec(text);
  if (match) {
    const [, d, mo, h, mi] = match;
    return validDateParts(+d, +mo, +h, +mi) ? { day: +d, month: +mo, hour: +h, minute: +mi, prefixLength: match[0].length } : null;
  }
  match = PREFIX_TIME_RE.exec(text);
  if (match) {
    const [, h, mi, d, mo] = match;
    return validDateParts(+d, +mo, +h, +mi) ? { day: +d, month: +mo, hour: +h, minute: +mi, prefixLength: match[0].length } : null;
  }
  match = SUFFIX_TIME_RE.exec(text);
  if (match) {
    const [, h, mi, d, mo] = match;
    return validDateParts(+d, +mo, +h, +mi) ? { day: +d, month: +mo, hour: +h, minute: +mi, prefixLength: 0 } : null;
  }
  return null;
}

// Kunci waktu yang bisa dibandingkan antar label: "MM-DDTHH:MM" (tanpa tahun).
export function eventListingTimeKey(name = '') {
  const parsed = parseEventListingTime(name);
  if (!parsed) return '';
  const pad = value => String(value).padStart(2, '0');
  return `${pad(parsed.month)}-${pad(parsed.day)}T${pad(parsed.hour)}:${pad(parsed.minute)}`;
}

export function resolveEventListingKickoff(name = '', now = Date.now()) {
  const parsed = parseEventListingTime(name);
  if (!parsed) return null;
  return nearestYearDate(parsed.day, parsed.month, parsed.hour, parsed.minute, now);
}

// Jendela tampil untuk listing bertanggal. Ini BUKAN klaim bahwa acara sedang
// tayang: UI tetap menandainya sebagai jadwal tentatif.
export function tentativeEventWindow(channel = {}, now = Date.now()) {
  const kickoff = resolveEventListingKickoff(channel?.name, now);
  if (!kickoff) return null;
  const start = kickoff;
  const end = kickoff + EVENT_WINDOW.durationMs;
  if (kickoff < now - EVENT_WINDOW.pastMs) return null;
  if (kickoff > now + EVENT_WINDOW.futureMs) return null;
  return { start, end, kickoff, tentative: true };
}

export function isTentativeListingInRange(channel = {}, now = Date.now()) {
  return Boolean(tentativeEventWindow(channel, now));
}

export function liveEventServerLabel(name = '') {
  const match = SERVER_MARKER_RE.exec(String(name || ''));
  SERVER_MARKER_RE.lastIndex = 0;
  if (!match) return '';
  const label = match[0].replace(/[()]/g, '').trim();
  return label ? label.replace(/\s+/g, ' ') : '';
}

// Nama pertandingan tanpa penanda server, tanggal, dan status "(LIVE)".
export function liveEventTeamsKey(name = '') {
  const text = String(name || '')
    .replace(BRACKET_TIME_RE, ' ')
    .replace(PREFIX_TIME_RE, ' ')
    .replace(SUFFIX_TIME_RE, ' ')
    .replace(SERVER_MARKER_RE, ' ');
  SERVER_MARKER_RE.lastIndex = 0;
  const cleaned = normalizeText(
    text
      .replace(/\((?:live|sedang\s*tayang)[^)]*\)/gi, ' ')
      .replace(/\b(?:live|sedang\s*tayang)\b/gi, ' '),
  );
  if (!/\bvs\b|\bversus\b/.test(` ${cleaned} `)) return '';
  return cleaned.replace(/\bversus\b/g, 'vs').replace(/\s+/g, ' ').trim();
}

export function liveEventFixtureKey(channel = {}) {
  const teams = liveEventTeamsKey(channel?.name);
  if (!teams) return '';
  return `${teams}#${eventListingTimeKey(channel?.name)}`;
}

// Dua server adalah siaran pertandingan yang sama bila nama timnya identik dan
// waktunya cocok. Bila salah satu label tidak memuat waktu, penanda server
// "(Server N)"/"(Nhà Đài N)" menjadi bukti bahwa keduanya listing kembar.
export function sameLiveEventBroadcast(first = {}, second = {}) {
  const a = liveEventTeamsKey(first?.name);
  const b = liveEventTeamsKey(second?.name);
  if (!a || !b || a !== b) return false;
  const timeA = eventListingTimeKey(first?.name);
  const timeB = eventListingTimeKey(second?.name);
  if (timeA && timeB) return timeA === timeB;
  return Boolean(liveEventServerLabel(first?.name) || liveEventServerLabel(second?.name));
}

// Kunci grup server untuk pemutar: pertandingan yang sama → satu grup.
export function liveEventGroupKey(channel = {}) {
  const teams = liveEventTeamsKey(channel?.name);
  return teams ? `event:${teams}` : '';
}

export const LIVE_COMPETITIONS = Object.freeze([
  {
    id: 'voli-korea',
    label: 'Bola Voli Korea',
    hint: 'KOVO V-League — Megawati Hangestri & Boy Arnes (Red Sparks / Korean Air)',
    pattern: /\b(?:voli|volley|kovo|v[\s-]?league|red\s*sparks|korean\s*air|megawati|boy\s*arnes)\b/i,
    carriers: /^(?:spotv|kbs\s*n\s*sports|mbc\s*sports|sbs\s*sports)\b/i,
  },
  {
    id: 'badminton',
    label: 'Badminton',
    hint: 'BWF World Tour, All England, Thomas/Uber Cup',
    pattern: /\b(?:badminton|bulu\s*tangkis|bwf|all\s*england|thomas\s*cup|uber\s*cup|sudirman\s*cup)\b/i,
    carriers: /^(?:spotv|bwf)\b/i,
  },
  {
    id: 'timnas',
    label: 'Timnas Indonesia',
    hint: 'Kualifikasi, Piala AFF, SEA Games — Timnas Garuda',
    // "Garuda TV" adalah stasiun, jadi kata "garuda" saja tidak dipakai.
    pattern: /\b(?:timnas|piala\s*aff|sea\s*games|indonesia\s+(?:vs|u-?\d{2}))\b/i,
  },
  {
    id: 'ucl',
    label: 'Liga Champions',
    hint: 'UEFA Champions League, Europa, Conference',
    pattern: /\b(?:champions\s*league|\bucl\b|\buel\b|\buecl\b|europa\s*league|conference\s*league)\b/i,
    exclude: /\b(?:afc|concacaf|conmebol|caf|strongman)\b/i,
  },
  {
    id: 'epl',
    label: 'Liga Inggris',
    hint: 'Premier League (EPL)',
    pattern: /\b(?:premier\s*league|\bepl\b)\b/i,
    exclude: /\blacrosse\b/i,
  },
  {
    id: 'serie-a',
    label: 'Serie A',
    hint: 'Liga Italia',
    pattern: /\bserie\s*a\b|\bliga\s*italia\b/i,
  },
  {
    id: 'la-liga',
    label: 'La Liga',
    hint: 'Liga Spanyol',
    pattern: /\bla\s*-?\s*liga\b|\bliga\s*spanyol\b/i,
  },
  {
    id: 'bundesliga',
    label: 'Bundesliga',
    hint: 'Liga Jerman',
    pattern: /\bbundes\s?liga\b/i,
  },
  {
    id: 'liga-1',
    label: 'Liga 1 Indonesia',
    hint: 'BRI Liga 1, Championship, Liga 2',
    pattern: /\bliga\s*[12]\b|\bbri\s*liga|pegadaian\s*championship/i,
  },
  {
    id: 'mls',
    label: 'MLS (Messi)',
    hint: 'Major League Soccer — Inter Miami',
    pattern: /\b(?:mls|major\s*league\s*soccer|inter\s*miami)\b/i,
  },
  {
    id: 'saudi',
    label: 'Liga Arab (Saudi)',
    hint: 'Saudi Pro League — Al Nassr (Ronaldo), Al Ittihad, Al Hilal',
    // "Saudi" saja terlalu luas: grup "Saudi Arabia" di katalog berisi film
    // dan berita. Fokus ke kanal penyiar dan nama klub/kompetisi.
    pattern: /\b(?:saudi\s*pro\s*league|roshn\s*league|king\s*cup|liga\s*arab|al[\s-]?(?:nassr|ittihad|hilal|ahli|qadsiah|shabab|ettifaq))\b/i,
    carriers: /^ssc\b/i,
  },
]);

const COMPETITION_BY_ID = new Map(LIVE_COMPETITIONS.map(item => [item.id, item]));

export function competitionById(id = '') {
  return COMPETITION_BY_ID.get(String(id || '')) || null;
}

export function competitionLabels(ids = []) {
  return (Array.isArray(ids) ? ids : []).map(id => COMPETITION_BY_ID.get(id)?.label).filter(Boolean);
}

// Kompetisi sebuah kanal/listing. `pattern` membaca nama + grup; `carriers`
// dipakai untuk kanal penyiar yang tidak menyebut kompetisi di namanya
// (mis. SPOTV untuk voli Korea, SSC untuk Liga Saudi) — UI menandainya
// sebagai "kanal penyiar", bukan klaim jadwal.
export function competitionIdsForChannel(channel = {}) {
  const name = String(channel?.name || '');
  const group = String(channel?.group || '');
  const category = String(channel?.category || '');
  const haystack = `${name} ${group} ${category}`;
  const ids = [];
  for (const competition of LIVE_COMPETITIONS) {
    // `exclude` mencegah tumpang tindih nyata: AFC Champions League bukan UCL,
    // Premier League Lacrosse bukan EPL, dan grup "Saudi Arabia" berisi film
    // atau berita, bukan Liga Saudi.
    if (competition.exclude && competition.exclude.test(haystack)) continue;
    if (competition.pattern.test(haystack)) ids.push(competition.id);
    else if (competition.carriers && competition.carriers.test(name.trim())) ids.push(competition.id);
  }
  return ids;
}

export function hasCompetition(channel = {}, id = '') {
  return competitionIdsForChannel(channel).includes(String(id || ''));
}

export function competitionCounts(channels = []) {
  const counts = new Map();
  for (const channel of channels) {
    for (const id of competitionIdsForChannel(channel)) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return counts;
}

// Urutan tampil hub Live Event: pertandingan yang sedang berjalan lebih dulu,
// lalu yang kickoff-nya paling dekat; sisanya mengikuti urutan asli.
export function liveEventSortRank(channel = {}, now = Date.now()) {
  const window = tentativeEventWindow(channel, now);
  if (!window) return { bucket: 2, at: Number.POSITIVE_INFINITY };
  const live = now >= window.start && now <= window.end;
  return { bucket: live ? 0 : 1, at: window.kickoff };
}
