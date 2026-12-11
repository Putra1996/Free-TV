import test from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U, isCleanStaticStreamUrl } from '../../lib/playlist.mjs';

// Potongan asli dari https://nonton.mcmc.my.id/playlist.m3u (dipangkas 2 entri).
const SAMPLE = `#EXTM3U
#EXTINF:-1 tvg-id="ch-004-0004" tvg-name="iNews" tvg-logo="https://www.visionplus.id/images/repository/583/583-LOGO-l.png" group-title="ETV Lite - Nasional",iNews
https://nonton.mcmc.my.id/live/ch-004-0004.m3u8
#EXTINF:-1 tvg-id="ch-036-0036" tvg-name="Originals" tvg-logo="https://www.visionplus.id/images/repository/360/273360-LOGO-l.png" group-title="ETV Lite - Movies",Originals
https://nonton.mcmc.my.id/live/ch-036-0036.m3u8
`;

test('playlist 1TV ETV Lite terbaca apa adanya', () => {
  const { channels, skipped } = parseM3U(SAMPLE, { baseUrl: 'https://nonton.mcmc.my.id/playlist.m3u' });
  assert.equal(skipped, 0);
  assert.equal(channels.length, 2);
  assert.deepEqual(
    channels.map(ch => [ch.name, ch.group, ch.url]),
    [
      ['iNews', 'ETV Lite - Nasional', 'https://nonton.mcmc.my.id/live/ch-004-0004.m3u8'],
      ['Originals', 'ETV Lite - Movies', 'https://nonton.mcmc.my.id/live/ch-036-0036.m3u8'],
    ],
  );
  assert.ok(channels.every(ch => ch.logo.startsWith('https://www.visionplus.id/')));
});

test('stream 1TV dianggap host bersih sehingga tersimpan di mirror statis', () => {
  // Catatan: UNSAFE_STATIC_HOST_RE diawali jangkar ^, sehingga pengecualian
  // `my.id` hanya kena host yang persis "my.id"; subdomain seperti
  // nonton.mcmc.my.id lolos. Karena itu kanal ini tidak dipangkas oleh
  // sanitizeStoredChannelsForStatic() dan tetap ada setelah muat ulang.
  assert.equal(isCleanStaticStreamUrl('https://nonton.mcmc.my.id/live/ch-004-0004.m3u8'), true);
});
