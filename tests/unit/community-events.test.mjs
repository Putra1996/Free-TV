import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import {
  COMMUNITY_EVENT_SOURCE, RBTV_EVENT_SOURCE, carryForwardCommunityEventDates, communityEventChannelId,
  curateCommunityEventChannels, extractLiveEventMeta, findMirroredPlaylistSlug,
  isCommunityEventSource, isRecentCommunityEventListing, isUnverifiableEventListing, parseM3U,
} from '../../lib/playlist.mjs';
import { createApplication } from '../../server.js';
import { fetchPlaylistViaBridge } from '../../src/lib/https-relay.js';
import { staticPlaylistApi } from '../../src/lib/library.js';

const now = Date.UTC(2026, 11, 4, 9, 0); // 16:00 WIB
const fixture = `#EXTM3U
#EXTINF:-1 tvg-logo="https://fixture.example/tracker.png" group-title="UPCOMING | Liga 1 Indonesia",[04/12 15:30 WIB] Bali United vs PSM Makassar (Server 1)
https://fixture.example/live1.m3u8
#EXTINF:-1 group-title="UPCOMING | Liga 1 Indonesia",[04/12 15:30 WIB] Bali United vs PSM Makassar (Server 2)
https://fixture.example/live2.m3u8?auth_key=private
#EXTINF:-1 group-title="UPCOMING | Liga 1 Indonesia",[04/12 15:30 WIB] Team A vs Team B
#EXTVLCOPT:http-referrer=https://locked.example/
https://fixture.example/locked.m3u8
#EXTINF:-1 group-title="UPCOMING | Liga 1 Indonesia",[04/12 15:30 WIB] Team C vs Team D
https://fixture.example/duplicate.m3u8
#EXTINF:-1 group-title="UPCOMING | Liga 1 Indonesia",[04/12 15:30 WIB] Team E vs Team F
https://fixture.example/duplicate.m3u8
`;

function listing(overrides = {}) {
  return {
    name: '[04/12 15:30 WIB] Bali United vs PSM Makassar (Server 1)',
    category: 'Live Event', group: 'UPCOMING | Liga 1 Indonesia',
    sourceUrl: COMMUNITY_EVENT_SOURCE.url, sourceUpdatedAt: now,
    ...overrides,
  };
}

test('the dynamic feed and cache-busting variants are not silently replaced with the Bone TV snapshot', () => {
  assert.equal(isCommunityEventSource(COMMUNITY_EVENT_SOURCE.url), true);
  assert.equal(isCommunityEventSource(`${COMMUNITY_EVENT_SOURCE.url}?v=1`), true);
  assert.equal(isCommunityEventSource('https://raw.githubusercontent.com.attacker.example/bang-joe/autoupdate/main/xoilac.m3u'), false);
  assert.equal(findMirroredPlaylistSlug(COMMUNITY_EVENT_SOURCE.url), null);
  assert.equal(findMirroredPlaylistSlug(`${COMMUNITY_EVENT_SOURCE.url}?v=1`), null);
  assert.equal(findMirroredPlaylistSlug('https://putra1996.github.io/Free-TV/public/katalog/bonetv.m3u'), 'bonetv');
  assert.deepEqual(extractLiveEventMeta({ sourceName: COMMUNITY_EVENT_SOURCE.name }).repoSources, []);
});

test('fetches the dynamic feed directly without the static mirror, including on failure', async () => {
  const previous = globalThis.location;
  globalThis.location = { origin: 'https://putra1996.github.io', protocol: 'https:', hostname: 'putra1996.github.io', pathname: '/Free-TV/' };
  try {
    const requests = [];
    const result = await fetchPlaylistViaBridge(COMMUNITY_EVENT_SOURCE.url, { fetchImpl: async (url, options) => {
      requests.push({ url: String(url), cache: options.cache, redirect: options.redirect });
      return new Response(fixture, { status: 200 });
    } });
    assert.equal(result.mirrored, undefined);
    assert.match(result.content, /Bali United vs PSM Makassar/);
    assert.deepEqual(requests, [{ url: COMMUNITY_EVENT_SOURCE.url, cache: 'no-store', redirect: 'error' }]);

    const failedRequests = [];
    await assert.rejects(fetchPlaylistViaBridge(COMMUNITY_EVENT_SOURCE.url, { fetchImpl: async url => {
      failedRequests.push(String(url));
      return new Response('unavailable', { status: 503 });
    } }));
    assert.deepEqual(failedRequests, [COMMUNITY_EVENT_SOURCE.url]);

    const redirectedRequests = [];
    await assert.rejects(fetchPlaylistViaBridge(COMMUNITY_EVENT_SOURCE.url, { fetchImpl: async url => {
      redirectedRequests.push(String(url));
      return new Response('https://putra1996.github.io/Free-TV/public/katalog/bonetv.m3u', { status: 200 });
    } }));
    assert.deepEqual(redirectedRequests, [COMMUNITY_EVENT_SOURCE.url]);

    const changedLocation = new Response(fixture, { status: 200 });
    Object.defineProperty(changedLocation, 'url', { value: 'https://elsewhere.example/old.m3u' });
    await assert.rejects(fetchPlaylistViaBridge(COMMUNITY_EVENT_SOURCE.url, { fetchImpl: async () => changedLocation }));
  } finally {
    if (previous === undefined) delete globalThis.location;
    else globalThis.location = previous;
  }
});

test('automatic event ingestion drops tokenized, header-locked and ambiguous links and tracking images', async () => {
  const parsed = parseM3U(fixture);
  const safe = curateCommunityEventChannels(parsed.channels);
  assert.equal(safe.length, 1);
  assert.match(safe[0].name, /Bali United vs PSM Makassar/);
  assert.equal(safe[0].logo, '');
  assert.equal(safe[0].logoUrl, '');
  assert.deepEqual(safe[0].headers, {});
  assert.equal(safe[0].providerTag, '');
  const returned = await staticPlaylistApi('/api/playlist', { url: COMMUNITY_EVENT_SOURCE.url, name: COMMUNITY_EVENT_SOURCE.name }, undefined,
    async () => new Response(fixture, { status: 200 }));
  assert.equal(returned.channels.length, 1);
  assert.equal(returned.skipped, 3);
  assert.equal(returned.channels[0].logo, '');
});

test('dated community entries are tentative, bounded and never become invented programme windows', () => {
  const event = listing();
  assert.equal(isRecentCommunityEventListing(event, now), true);
  assert.equal(isUnverifiableEventListing(event, now), false);
  assert.equal(event.eventStart, undefined);
  assert.equal(event.eventEnd, undefined);
  assert.equal(isRecentCommunityEventListing({ ...event, sourceUpdatedAt: now - 15 * 60_000 - 1 }, now), false);
  assert.equal(isRecentCommunityEventListing({ ...event, sourceUpdatedAt: now + 60_001 }, now), false);
  assert.equal(isRecentCommunityEventListing({ ...event, sourceUrl: 'https://fixture.example/other.m3u' }, now), false);
  assert.equal(isUnverifiableEventListing({ ...event, name: 'Bali United vs PSM Makassar (LIVE)' }, now), true);
  assert.equal(isUnverifiableEventListing({ ...event, name: '[30/02 15:30 WIB] Team A vs Team B' }, now), true);
  assert.equal(isUnverifiableEventListing({ ...event, name: '[04/12 15:30] Team A vs Team B' }, now), true);
  assert.equal(isUnverifiableEventListing({ ...event, name: '[04/12 15:30 WIB] Team A vs Team B', sourceUpdatedAt: now + 4 * 3600_000 }, now + 4 * 3600_000), true);
  assert.equal(isUnverifiableEventListing({ ...event, name: '[10/12 15:30 WIB] Team A vs Team B' }, now), true);
});

test('nearest-year filtering handles a New Year listing without asserting a year or end', () => {
  const beforeNewYear = Date.UTC(2026, 11, 31, 16, 50); // 23:50 WIB
  const event = listing({ name: '[01/01 00:15 WIB] Team A vs Team B', sourceUpdatedAt: beforeNewYear });
  assert.equal(isRecentCommunityEventListing(event, beforeNewYear), true);
  const muchLater = Date.UTC(2027, 0, 1, 4, 0); // 11:00 WIB
  assert.equal(isRecentCommunityEventListing({ ...event, sourceUpdatedAt: muchLater }, muchLater), false);
});

test('a dated listing may carry into an undated LIVE label only for the same recent identity', () => {
  const dated = curateCommunityEventChannels(parseM3U(`#EXTM3U\n#EXTINF:-1 tvg-id="match_srv1" group-title="UPCOMING | Liga 1 Indonesia",[04/12 15:30 WIB] Bali United vs PSM Makassar (Server 1)\nhttps://fixture.example/live.m3u8\n`).channels)[0];
  const live = curateCommunityEventChannels(parseM3U(`#EXTM3U\n#EXTINF:-1 tvg-id="match_srv1" group-title="LIVE | Liga 1 Indonesia",Bali United vs PSM Makassar (LIVE [0-0]) (Server 1)\nhttps://fixture.example/live.m3u8\n`).channels)[0];
  const previous = { url: COMMUNITY_EVENT_SOURCE.url, updatedAt: now, channels: [dated] };
  const next = { url: COMMUNITY_EVENT_SOURCE.url, updatedAt: now + 60_000, channels: [live] };
  const carried = carryForwardCommunityEventDates(next, previous, now + 60_000).channels[0];
  assert.equal(carried.name, dated.name);
  assert.equal(communityEventChannelId(carried), communityEventChannelId(dated));
  assert.equal(isUnverifiableEventListing({ ...carried, sourceUrl: next.url, sourceUpdatedAt: next.updatedAt }, now + 60_000), false);
  assert.equal(carried.eventStart, undefined);
  assert.equal(carried.eventEnd, undefined);
  assert.match(next.channels[0].name, /\(LIVE \[0-0\]\)/); // no mutation

  for (const changed of [
    { ...live, tvgId: '' },
    { ...live, tvgId: 'different_srv1' },
    { ...live, url: 'https://fixture.example/other.m3u8' },
    { ...live, name: 'Another Team vs Different Team (LIVE [0-0]) (Server 1)' },
    { ...live, group: 'UPCOMING | Liga 1 Indonesia' },
  ]) {
    assert.equal(carryForwardCommunityEventDates({ ...next, channels: [changed] }, previous, now + 60_000).channels[0].name, changed.name);
  }
  assert.equal(carryForwardCommunityEventDates(next, { ...previous, updatedAt: now - 16 * 60_000 }, now).channels[0].name, live.name);
  assert.equal(carryForwardCommunityEventDates(next, { ...previous, url: 'https://fixture.example/other.m3u' }, now).channels[0].name, live.name);
  assert.notEqual(communityEventChannelId(dated), dated.id);
  assert.notEqual(communityEventChannelId(dated), communityEventChannelId({ ...dated, name: '[04/12 15:30 WIB] Other A vs Other B (Server 1)' }));
  assert.notEqual(communityEventChannelId(dated), communityEventChannelId({ ...dated, tvgId: 'another_match_srv1' }));
});

test('Node playlist endpoint curates the feed before caching and does not retry denied access', async () => {
  const requests = [];
  let mode = 'ok';
  const service = createApplication({ signingKey: 'community-fixture-key', upstream: { requestPublic: async (url, options) => {
    requests.push({ url, userAgent: options.headers['user-agent'], allowRedirects: options.allowRedirects });
    if (mode === 'denied') throw Object.assign(new Error('Forbidden'), { upstreamStatus: 403 });
    const response = Readable.from([Buffer.from(fixture)]);
    return { response, finalUrl: mode === 'redirected' ? 'https://elsewhere.example/stale.m3u' : url };
  } } });
  const server = http.createServer(service.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/api/playlist`;
    const fetchPlaylist = () => fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: COMMUNITY_EVENT_SOURCE.url, fresh: true }) });
    const response = await fetchPlaylist();
    assert.equal(response.status, 200);
    const text = await response.text();
    const body = JSON.parse(text);
    assert.equal(body.channels.length, 1);
    assert.equal(body.skipped, 3);
    assert.doesNotMatch(text, /auth_key|tracker\.png|locked\.example/);
    assert.deepEqual(requests[0], { url: COMMUNITY_EVENT_SOURCE.url, userAgent: 'Tivora/2.1', allowRedirects: false });

    mode = 'denied';
    const rejected = await fetchPlaylist();
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).status, 403);
    assert.equal(requests.length, 2); // no identity-spoofing retries or mirror

    mode = 'redirected';
    assert.equal((await fetchPlaylist()).status, 422);
    assert.equal(requests.length, 3);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await service.close();
  }
});

test('RBTV Jogja is recognized as a community event source alongside Xoilac', () => {
  assert.equal(isCommunityEventSource(RBTV_EVENT_SOURCE.url), true);
  assert.equal(isCommunityEventSource(COMMUNITY_EVENT_SOURCE.url), true);
  assert.equal(isCommunityEventSource('https://raw.githubusercontent.com.attacker.example/bang-joe/autoupdate/main/xoilac.m3u'), false);
  assert.equal(findMirroredPlaylistSlug(RBTV_EVENT_SOURCE.url), null);
  assert.equal(findMirroredPlaylistSlug(COMMUNITY_EVENT_SOURCE.url), null);
});

test('RBTV Jogja is not an integrated mirror slug (single-stream URL, not M3U playlist)', () => {
  assert.equal(findMirroredPlaylistSlug(RBTV_EVENT_SOURCE.url), null);
  assert.equal(findMirroredPlaylistSlug('https://official.rbtvjogja.tv/live/mychannel.m3u8'), null);
});

test('isCommunityEventSource rejects RBTV look-alike and attacker domains', () => {
  assert.equal(isCommunityEventSource('https://rbtvjogja.attacker.example/live/mychannel.m3u8'), false);
  assert.equal(isCommunityEventSource('https://official.rbtvjogja.tv.evil.example/live/mychannel.m3u8'), false);
  assert.equal(isCommunityEventSource('https://official.rbtvjogja.tv:8443/live/mychannel.m3u8'), false);
  // Cache-busting query variants still match the source (consistent with Xoilac behavior)
  assert.equal(isCommunityEventSource('https://official.rbtvjogja.tv/live/mychannel.m3u8?token=1'), true);
});
