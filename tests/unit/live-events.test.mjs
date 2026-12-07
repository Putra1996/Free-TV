import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_COMPETITIONS,
  competitionCounts,
  competitionIdsForChannel,
  eventListingTimeKey,
  liveEventFixtureKey,
  liveEventGroupKey,
  liveEventServerLabel,
  liveEventSortRank,
  liveEventTeamsKey,
  parseEventListingTime,
  sameLiveEventBroadcast,
  tentativeEventWindow,
} from '../../lib/live-events.mjs';
import { canFailoverBetweenChannels, isLiveEventChannel, isUnverifiableEventListing } from '../../lib/playlist.mjs';

// 7 Desember 2026, 18:00 WIB
const now = Date.UTC(2026, 11, 7, 11, 0);

test('parseEventListingTime membaca tiga gaya label playlist dan menolak tanggal mustahil', () => {
  assert.deepEqual(parseEventListingTime('[07/12 20:45 WIB] Pakhtakor vs Tractor'), { day: 7, month: 12, hour: 20, minute: 45, prefixLength: 18 });
  assert.deepEqual(parseEventListingTime('01:00 26/07 Standard Liège vs Juventus'), { day: 26, month: 7, hour: 1, minute: 0, prefixLength: 12 });
  assert.deepEqual(parseEventListingTime('Standard Liège vs Juventus | 01:00 26/07'), { day: 26, month: 7, hour: 1, minute: 0, prefixLength: 0 });
  assert.equal(parseEventListingTime('Asian Games 2026 1'), null);
  assert.equal(parseEventListingTime('[30/02 15:30 WIB] Team A vs Team B'), null, '30 Februari tidak ada');
  assert.equal(parseEventListingTime('[07/12 25:00 WIB] Team A vs Team B'), null, 'jam 25 tidak ada');
  assert.equal(eventListingTimeKey('[07/12 20:45 WIB] A vs B'), '12-07T20:45');
});

test('tentativeEventWindow membatasi jadwal ke jendela aman', () => {
  const upcoming = tentativeEventWindow({ name: '[07/12 20:45 WIB] Pakhtakor vs Tractor' }, now);
  assert.ok(upcoming, 'kickoff beberapa jam ke depan harus tampil');
  assert.equal(upcoming.start, Date.UTC(2026, 11, 7, 20, 45) - 7 * 3600_000);
  assert.equal(upcoming.end - upcoming.start, 3 * 3600_000);
  assert.equal(upcoming.tentative, true);

  assert.equal(tentativeEventWindow({ name: '[07/12 08:00 WIB] A vs B' }, now), null, 'sudah lewat jauh');
  assert.equal(tentativeEventWindow({ name: '[25/12 20:45 WIB] A vs B' }, now), null, 'lebih dari sepekan');
  assert.equal(tentativeEventWindow({ name: 'A vs B' }, now), null, 'tanpa waktu');

  // Listing 01/01 di akhir Desember harus memakai tahun berikutnya.
  const newYear = Date.UTC(2026, 11, 31, 16, 50);
  const window = tentativeEventWindow({ name: '[01/01 00:15 WIB] A vs B' }, newYear);
  assert.ok(window);
  assert.equal(new Date(window.start + 7 * 3600_000).toISOString().slice(0, 10), '2027-01-01');
});

test('server dari pertandingan yang sama dikenali, pertandingan lain tidak', () => {
  const s1 = { id: '1', name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)', category: 'Live Event', group: 'Live Event | UPCOMING | AFC Champions League Elite' };
  const s2 = { id: '2', name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 2)', category: 'Live Event', group: 'Live Event | UPCOMING | AFC Champions League Elite' };
  const other = { id: '3', name: '[07/12 23:00 WIB] Al-Wasl SC vs Al Ittihad(KSA) (Server 1)', category: 'Live Event' };
  assert.equal(liveEventTeamsKey(s1.name), 'pakhtakor vs tractor s c');
  assert.equal(liveEventServerLabel(s1.name), 'Server 1');
  assert.equal(liveEventGroupKey(s1), 'event:pakhtakor vs tractor s c');
  assert.equal(sameLiveEventBroadcast(s1, s2), true);
  assert.equal(sameLiveEventBroadcast(s1, other), false);
  // Tim sama, kickoff beda → pertandingan berbeda.
  assert.equal(sameLiveEventBroadcast(s1, { ...s2, name: '[14/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 2)' }), false);
  // Tanpa penanda server dan tanpa waktu, identitas tidak cukup (dipakai juga oleh audit katalog).
  assert.equal(sameLiveEventBroadcast({ name: 'Tim A vs Tim B' }, { name: 'Tim A vs Tim B' }), false);
  // Satu sisi berlabel LIVE tanpa tanggal tetap dianggap kembar bila ada penanda server.
  assert.equal(sameLiveEventBroadcast({ name: 'Bali United vs PSM Makassar (LIVE) (Server 1)' }, { name: 'Bali United vs PSM Makassar' }), true);
  assert.ok(liveEventFixtureKey(s1).startsWith('pakhtakor vs tractor s c#12-07T20:45'));
});

test('failover antar server pertandingan diizinkan, antar pertandingan tidak', () => {
  const s1 = { id: '1', name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)', category: 'Live Event', url: 'https://a.example/live.m3u8' };
  const s2 = { id: '2', name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 2)', category: 'Live Event', url: 'https://b.example/live.m3u8' };
  const other = { id: '3', name: '[07/12 23:00 WIB] Al-Wasl SC vs Al Ittihad(KSA) (Server 1)', category: 'Live Event', url: 'https://c.example/live.m3u8' };
  assert.equal(canFailoverBetweenChannels(s1, s2), true);
  assert.equal(canFailoverBetweenChannels(s1, other), false);
  // Label acara identik tanpa bukti server/waktu tetap ditolak (uji identitas lama).
  assert.equal(canFailoverBetweenChannels(
    { id: 'x', name: 'Tim A vs Tim B', category: 'Live Event', url: 'https://x.example/1.m3u8' },
    { id: 'y', name: 'Tim A vs Tim B', category: 'Live Event', url: 'https://y.example/2.m3u8' },
  ), false);
});

test('listing bawaan katalog tampil hanya bila kickoff-nya masih masuk jendela', () => {
  const base = { category: 'Live Event', url: 'https://cdn.example/live.m3u8', group: 'Live Event | UPCOMING | AFC Champions League Elite' };
  assert.equal(isLiveEventChannel(base), true);
  assert.equal(isUnverifiableEventListing({ ...base, name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)' }, now), false);
  assert.equal(isUnverifiableEventListing({ ...base, name: '[01/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)' }, now), true, 'jadwal lama disembunyikan');
  assert.equal(isUnverifiableEventListing({ ...base, name: '[25/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)' }, now), true, 'terlalu jauh');
  assert.equal(isUnverifiableEventListing({ ...base, name: '[30/02 20:45 WIB] Team A vs Team B' }, now), true, 'tanggal mustahil');
  assert.equal(isUnverifiableEventListing({ ...base, name: 'Asian Games 2026 1' }, now), true, 'tanpa tanggal tetap tandanya tidak jelas');
});

test('kompetisi dipetakan dari nama, grup, dan kanal penyiar', () => {
  assert.deepEqual(competitionIdsForChannel({ name: 'SSC 1', category: 'Olahraga' }), ['saudi']);
  assert.deepEqual(competitionIdsForChannel({ name: 'SPOTV', category: 'Olahraga' }), ['voli-korea', 'badminton']);
  assert.deepEqual(competitionIdsForChannel({ name: 'TIMNAS DAY 2', category: 'Sepak Bola' }), ['timnas']);
  assert.deepEqual(competitionIdsForChannel({ name: 'Manchester United vs RB Leipzig', category: 'Live Event', group: 'Live Event | Live UCL UEL UECL' }), ['ucl']);
  // AFC/Concacaf bukan UCL, "Premier League Lacrosse" bukan EPL, dan grup
  // "Saudi Arabia" di katalog berisi film/berita — semuanya harus ditolak.
  assert.deepEqual(competitionIdsForChannel({ name: 'Pohang Steelers vs Shanghai Port', category: 'Live Event', group: 'Live Event | UPCOMING | AFC Champions League Elite' }), []);
  assert.deepEqual(competitionIdsForChannel({ name: 'Premier League Lacrosse (Int\')', category: 'Sepak Bola' }), []);
  assert.deepEqual(competitionIdsForChannel({ name: 'MBC Mood (1080p)', category: 'TV Internasional', group: 'Saudi Arabia' }), []);
  assert.deepEqual(competitionIdsForChannel({ name: 'Garuda TV HD', category: 'TV Indonesia' }), [], 'Garuda TV bukan timnas');
  assert.deepEqual(competitionIdsForChannel({ name: 'Inter Miami vs New York City FC', category: 'Live Event' }), ['mls']);
  assert.deepEqual(competitionIdsForChannel({ name: 'Al Nassr vs Al Hilal', category: 'Live Event' }), ['saudi']);
  assert.deepEqual(competitionIdsForChannel({ name: 'Proliga Voli Putri', category: 'Olahraga Voli' }), ['voli-korea']);
  assert.deepEqual(competitionIdsForChannel({ name: 'TVRI Nasional', category: 'TV Indonesia' }), []);
  assert.equal(LIVE_COMPETITIONS.every(item => item.id && item.label && item.pattern instanceof RegExp), true);

  const counts = competitionCounts([
    { name: 'SSC 1' },
    { name: 'SSC 2' },
    { name: 'SPOTV' },
    { name: 'BWF All England' },
  ]);
  assert.equal(counts.get('saudi'), 2);
  assert.equal(counts.get('voli-korea'), 1);
  assert.equal(counts.get('badminton'), 2);
});

test('urutan hub: pertandingan berjalan lebih dulu, lalu kickoff terdekat', () => {
  const live = { name: '[07/12 17:30 WIB] Persiku Kudus vs Sumsel United (LIVE)' };
  const soon = { name: '[07/12 20:45 WIB] Pakhtakor vs Tractor S.C. (Server 1)' };
  const later = { name: '[09/12 03:00 WIB] Manchester United vs RB Leipzig (Server 1)' };
  const station = { name: 'SCTV' };
  const ranks = [later, station, soon, live].map(channel => liveEventSortRank(channel, now));
  assert.deepEqual(ranks.map(rank => rank.bucket), [1, 2, 1, 0]);
  assert.ok(ranks[2].at < ranks[0].at, 'kickoff lebih dekat diurutkan lebih dulu');
  assert.equal(ranks[3].at, Date.UTC(2026, 11, 7, 17, 30) - 7 * 3600_000);
});
