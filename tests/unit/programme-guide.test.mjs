import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import {
  GUIDE_MAX_BYTES, GUIDE_URL, formatProgrammeWindow, guideChannelId,
  parseXmltvGuide, parseXmltvTime, programmeMatchesQuery, programmesForChannel, programmeStatus,
} from '../../lib/programme-guide.mjs';
import { hasReliablePlaylistEventWindow, isUnverifiableEventListing } from '../../lib/playlist.mjs';
import { guideCoverage } from '../../src/lib/use-programme-guide.js';
import { createApplication } from '../../server.js';

const now = Date.UTC(2026, 10, 29, 5, 0, 0);
const localXmlTime = timestamp => `${new Date(timestamp + 7 * 3600000).toISOString().replace(/[-:T]/g, '').slice(0, 14)} +0700`;
const item = (channel, title, start, end, category = '') => `<programme channel="${channel}" start="${localXmlTime(start)}" stop="${localXmlTime(end)}"><title lang="id">${title}</title>${category ? `<category>${category}</category>` : ''}</programme>`;
const xml = `<?xml version="1.0"?><tv>
  <channel id="TransTV.id"><display-name>Trans TV</display-name></channel>
  <channel id="SCTV.id"><display-name>SCTV</display-name></channel>
  <channel id="beInSports1.id"><display-name>beIN Sports 1</display-name></channel>
  ${item('TransTV.id', 'Berita Pagi', now - 1800000, now + 1800000, 'Berita')}
  ${item('TransTV.id', 'Film Drama Fantasi', now + 1800000, now + 7200000, 'Film')}
  ${item('SCTV.id', 'IDN vs JPN', now + 3600000, now + 10800000, 'Sepak Bola')}
  ${item('SCTV.id', 'Jadwal belum tersedia', now, now + 1800000)}
  ${item('TransTV.id', 'Acara Lampau', now - 7200000, now - 3600000)}
  <programme channel="TransTV.id" start="20261129120000" stop="20261129130000"><title>Tanpa zona waktu</title></programme>
  <programme channel="TransTV.id" start="${localXmlTime(now)}" stop="${localXmlTime(now - 1)}"><title>Terbalik</title></programme>
</tv>`;
const trans = { id: 'trans', name: 'Trans TV HD', url: 'https://live.cnnindonesia.com/transtv/smil:transtv/playlist.m3u8', tvgId: 'TransTV.id' };
const sctv = { id: 'sctv', name: 'SCTV HD (Oxygen)', url: 'https://cdn1-reg2.mm.oxygen.id/hls/sctv/index.m3u8', tvgId: 'SCTV.id' };

test('XMLTV time parsing respects offsets, rejects ambiguous and invalid calendar dates', () => {
  assert.equal(parseXmltvTime('20261129120000 +0700'), now);
  assert.equal(parseXmltvTime('20261129000000 -0500'), now);
  assert.equal(parseXmltvTime('20261129050000 Z'), now);
  assert.equal(parseXmltvTime('20261129120000'), null);
  assert.equal(parseXmltvTime('20260230050000 +0700'), null);
  assert.equal(parseXmltvTime('20261129120000 +1460'), null);
});

test('all genres are indexed with source, real start/end and explicit WIB formatting', async () => {
  const guide = await parseXmltvGuide(xml, { now });
  assert.equal(guideChannelId(trans, guide), 'TransTV.id');
  assert.equal(guideChannelId(sctv, guide), 'SCTV.id');
  const schedule = programmesForChannel(trans, guide, now);
  assert.deepEqual(schedule.map(entry => entry.title), ['Berita Pagi', 'Film Drama Fantasi']);
  assert.equal(programmeStatus(schedule[0], now), 'current');
  assert.equal(programmeStatus(schedule[0], now + 1800000), 'expired');
  assert.equal(programmeStatus(schedule[1], now), 'upcoming');
  assert.match(formatProgrammeWindow(schedule[0]), /WIB$/);
  assert.equal(schedule[0].sourceUrl, GUIDE_URL);
  assert.equal(programmeMatchesQuery(schedule[1], 'film fantasi'), true);
  assert.equal(programmeMatchesQuery(schedule[0], 'berita'), true);
  const match = programmesForChannel(sctv, guide, now)[0];
  assert.equal(programmeMatchesQuery(match, 'indonesia vs jepang'), true);
  assert.equal(programmeMatchesQuery({ title: 'Indonesia vs Jepang', categories: [] }, 'IDN JPN'), true);
  assert.equal(programmeMatchesQuery(match, 'liga inggris'), false);
  assert.equal(programmeMatchesQuery({ title: 'English Premier League', categories: [] }, 'liga inggris'), true);
});

test('matching needs an unambiguous name, an Indonesia provider and no region or guide-ID conflict', async () => {
  const guide = await parseXmltvGuide(xml, { now });
  assert.equal(guideChannelId({ ...sctv, tvgId: 'TransTV.id' }, guide), null);
  assert.equal(guideChannelId({ ...sctv, identityConflict: true }, guide), null);
  assert.equal(guideChannelId({ ...sctv, url: 'https://example.com/sctv.m3u8' }, guide), null);
  assert.equal(guideChannelId({ ...sctv, url: 'https://oxygen.id.attacker.example/sctv.m3u8' }, guide), null);
  const australianFeed = { name: 'beIN Sports 1 (Australia)', tvgId: 'beInSports1.id', url: 'https://otte.live.fly.ww.aiv-cdn.net/syd-nitro/live/test.mpd' };
  assert.equal(guideChannelId(australianFeed, guide), null);
  const duplicateGuide = await parseXmltvGuide(xml.replace('</tv>', '<channel id="AnotherSCTV.id"><display-name>SCTV</display-name></channel></tv>'), { now });
  assert.equal(guideChannelId(sctv, duplicateGuide), null);
});

test('invalid XML, doctypes, unreasonably large input and placeholders cannot become a schedule', async () => {
  await assert.rejects(parseXmltvGuide('<!DOCTYPE tv [<!ENTITY x "hello">]><tv/>', { now }));
  await assert.rejects(parseXmltvGuide('<tv><programme></tv>', { now }));
  await assert.rejects(parseXmltvGuide(`<tv>${'x'.repeat(GUIDE_MAX_BYTES)}</tv>`, { now }));
  const guide = await parseXmltvGuide(xml, { now });
  assert.deepEqual(programmesForChannel(sctv, guide, now).map(entry => entry.title), ['IDN vs JPN']);
});

test('stale, missing and far-future guide coverage is not presented as fresh', async () => {
  const guide = await parseXmltvGuide(xml, { now });
  assert.equal(guideCoverage({ guide: null, loading: true }, now), 'loading');
  assert.equal(guideCoverage({ guide: null, loading: false }, now), 'unavailable');
  assert.equal(guideCoverage({ guide, fetchedAt: now }, now), 'ready');
  assert.equal(guideCoverage({ guide, fetchedAt: now - 4 * 3600000 }, now), 'stale');
  assert.equal(guideCoverage({ guide, fetchedAt: now + 10800000 }, now + 10800000), 'stale');
  assert.equal(guideCoverage({ guide: { earliestStart: now + 8 * 86400000, latestEnd: now + 9 * 86400000 }, fetchedAt: now }, now), 'unavailable');
});

test('playlist events require a bounded, unexpired start and end and retain attribution', () => {
  const event = { name: 'Indonesia vs Jepang', category: 'Live Event', url: 'https://example.com/event.m3u8', sourceName: 'Contoh', eventStart: (now + 1000) / 1000, eventEnd: (now + 3600000) / 1000 };
  assert.equal(hasReliablePlaylistEventWindow(event, now), true);
  assert.equal(isUnverifiableEventListing(event, now), false);
  assert.equal(programmesForChannel(event, null, now)[0].sourceName, 'Playlist Contoh');
  assert.equal(isUnverifiableEventListing({ ...event, eventEnd: 0 }, now), true);
  assert.equal(isUnverifiableEventListing({ ...event, eventStart: (now - 7200000) / 1000, eventEnd: (now - 3600000) / 1000 }, now), true);
  assert.equal(isUnverifiableEventListing({ name: '[NFL] Saints at Bengals', category: 'Live Event' }, now), true);
  assert.equal(isUnverifiableEventListing({ name: 'Asian Games 2026 1', category: 'Live Event' }, now), true);
  assert.equal(isUnverifiableEventListing({ name: 'Tennis Channel', category: 'Olahraga' }, now), false);
});

test('Node guide endpoint fetches only its fixed source and bounds the response', async () => {
  let requested = '';
  let oversized = false;
  const service = createApplication({ upstream: { requestPublic: async url => {
    requested = url;
    const response = Readable.from([oversized ? Buffer.alloc(GUIDE_MAX_BYTES + 1) : Buffer.from(xml)]);
    response.headers = { 'content-type': 'application/xml' };
    return { response, finalUrl: url };
  } } });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/guide?url=https://other.example/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Berita Pagi/);
    assert.equal(requested, GUIDE_URL);
    oversized = true;
    assert.equal((await fetch(`${base}/api/guide`)).status, 502);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await service.close();
  }
});
