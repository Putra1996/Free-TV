// Adaptor untuk tvstreamindonesia.my.id.
//
// Situs itu tidak menyediakan file .m3u: daftar pertandingan hanya tersedia
// sebagai JSON (`/api/matches`) dan setiap server pertandingan adalah endpoint
// HLS sendiri (`/api/live-stream?matchId=...&serverIndex=N`). Modul ini
// mengubah JSON tersebut menjadi playlist M3U yang bisa dibaca aplikasi, dengan
// bentuk entri yang sama seperti live event lain: satu pertandingan = beberapa
// server cadangan, jadwal kick-off disimpan di tvg-start/tvg-expire.

export const TVSTREAM_ORIGIN = 'https://tvstreamindonesia.my.id';
export const TVSTREAM_MATCHES_URL = `${TVSTREAM_ORIGIN}/api/matches`;
export const TVSTREAM_FEED_URL = 'https://raw.githubusercontent.com/Putra1996/Free-TV/main/public/live/tvstream.m3u';

const KICKOFF_WINDOW_BEFORE_MS = 2 * 60 * 60 * 1000;
const KICKOFF_WINDOW_AFTER_MS = 48 * 60 * 60 * 1000;
const MAX_MATCHES = 80;
const MAX_SERVERS = 4;
const MATCH_DURATION_SECONDS = 3 * 60 * 60;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

const clean = value => String(value ?? '')
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/\s{2,}/g, ' ')
  .replace(/"/g, "'")
  .trim();

export function wibStamp(timeMs) {
  const date = new Date(Number(timeMs) + WIB_OFFSET_MS);
  if (Number.isNaN(date.getTime())) return '';
  const pad = value => String(value).padStart(2, '0');
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} WIB`;
}

function matchServers(match) {
  const list = Array.isArray(match?.liveList) ? match.liveList : [];
  const servers = [];
  for (let index = 0; index < Math.min(list.length, MAX_SERVERS); index++) {
    servers.push({ index, label: clean(list[index]?.name) || `Server ${index + 1}` });
  }
  return servers;
}

function matchState(match, now) {
  const status = String(match?.status || '').toLowerCase();
  const kickoff = Number(match?.matchTime ?? match?.date ?? 0);
  if (status === 'live' || ['live', 'playing', 'inplay'].includes(status)) return 'LIVE';
  if (!kickoff) return '';
  const delta = kickoff - now;
  if (delta < -KICKOFF_WINDOW_BEFORE_MS) return ''; // sudah lewat
  if (delta > KICKOFF_WINDOW_AFTER_MS) return ''; // terlalu jauh
  return 'UPCOMING';
}

export function buildTvstreamPlaylist(payload, { now = Date.now() } = {}) {
  const matches = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  const seen = new Set();
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '# Playlist live event TVStream Indonesia — dibuat otomatis dari /api/matches.',
    '# Satu pertandingan tampil sebagai beberapa server (Server 1-4).',
  ];

  let added = 0;
  for (const match of matches) {
    if (added >= MAX_MATCHES) break;
    const id = clean(match?.matchId || match?.betsapiId);
    if (!id || seen.has(id)) continue;
    const state = matchState(match, now);
    if (!state) continue;
    const servers = matchServers(match);
    if (!servers.length) continue;
    seen.add(id);

    const home = clean(match?.homeName || match?.home) || 'Home';
    const away = clean(match?.awayName || match?.away) || 'Away';
    const league = clean(match?.leagueName || match?.competition) || 'Live Event';
    const kickoff = Number(match?.matchTime ?? match?.date ?? 0);
    const stamp = kickoff ? wibStamp(kickoff) : '';
    const start = kickoff ? Math.round(kickoff / 1000) : '';
    const end = kickoff ? start + MATCH_DURATION_SECONDS : '';
    const logo = clean(match?.leagueLogo || match?.competitionLogo);
    const title = `${stamp ? `[${stamp.replace(' WIB', '')}] ` : ''}${home} vs ${away}`;

    for (const server of servers) {
      const attrs = [
        `tvg-id="${id}_srv${server.index + 1}"`,
        'data-source="TVStream Indonesia"',
        `group-title="Live Event | ${state} | ${league}"`,
      ];
      if (logo) attrs.push(`tvg-logo="${logo}"`);
      if (start) attrs.push(`tvg-start="${start}"`, `tvg-expire="${end}"`);
      lines.push(`#EXTINF:-1 ${attrs.join(' ')},${title} (${server.label})`);
      lines.push(`${TVSTREAM_ORIGIN}/api/live-stream?matchId=${encodeURIComponent(id)}&serverIndex=${server.index}`);
    }
    added++;
  }
  return `${lines.join('\n')}\n`;
}
