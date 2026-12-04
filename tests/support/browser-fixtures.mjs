import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseM3U } from '../../lib/playlist.mjs';
import { generateMedia, mediaDirectory, sizes } from './generate-media.mjs';
import { mockOnlineProbes, seedLibrary } from './library-fixtures.mjs';

export const testPlaylist = { id: 'pl-quality-test', name: 'Playlist Uji Streaming', url: 'https://media.example/playlist.m3u', type: 'url', enabled: true, updatedAt: Date.now(), channels: parseM3U('#EXTM3U\n#EXTINF:-1 group-title="Dokumenter",Studio Alpha HD\nhttps://media.example/alpha.m3u8\n#EXTINF:-1 group-title="Film",Studio Beta HD\nhttps://media.example/beta.m3u8\n').channels };

export async function installStreamFixtures(page, { quality = '720', adaptive = false, live = true, onlyHeight = null, playlist = testPlaylist } = {}) {
  await generateMedia();
  await seedLibrary(page, playlist);
  await mockOnlineProbes(page);
  await page.addInitScript(({ quality, adaptive }) => { if (!localStorage.getItem('tivora.settings.v1')) localStorage.setItem('tivora.settings.v1', JSON.stringify({ quality, adaptive, muted: true, compatibility: true, autoplay: true })); }, { quality, adaptive });
  await page.route('**/api/play/prewarm', route => route.fulfill({ json: { ok: true, warmed: 0 } }));
  const observed = { sourceRequests: 0, conversionRequests: 0, segments: [], sourceNames: [] };
  await page.route('**/api/play', async route => {
    observed.sourceRequests++;
    const data = route.request().postDataJSON();
    observed.sourceNames.push(data.url.endsWith('beta.m3u8') ? 'beta' : 'alpha');
    await route.fulfill({ json: { streamUrl: '/__stream_fixture/master.m3u8', kind: 'hls', capabilities: { maxTranscodeHeight: 1080, maxSessions: 3, warmSeconds: 18, transcoding: true } } });
  });
  await page.route('**/api/compat/acquire', route => { observed.conversionRequests++; return route.fulfill({ status: 422, json: { error: 'Konversi tidak diperlukan untuk fixture HLS native ini.' } }); });
  const started = Date.now();
  await page.route('**/__stream_fixture/**', async route => {
    const url = new URL(route.request().url());
    const relative = url.pathname.replace('/__stream_fixture/', '');
    if (relative === 'master.m3u8') {
      const content = '#EXTM3U\n#EXT-X-VERSION:3\n' + sizes.filter(size => !onlyHeight || size.height === onlyHeight).map(size => `#EXT-X-STREAM-INF:BANDWIDTH=${size.bandwidth},RESOLUTION=${size.width}x${size.height}\n${size.height}/index.m3u8`).join('\n');
      return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: content });
    }
    const match = /^(480|720|1080|2160)\/(index\.m3u8|segment_\d{3}\.ts)$/.exec(relative);
    if (!match) return route.fulfill({ status: 404, body: '' });
    if (relative.endsWith('.m3u8')) {
      let text = await readFile(path.join(mediaDirectory, relative), 'utf8');
      if (live) {
        const last = Math.min(29, 2 + Math.floor((Date.now() - started) / 2000));
        const first = Math.max(0, last - 4);
        const segments = [];
        for (let i = first; i <= last; i++) segments.push(`#EXTINF:2.000000,\nsegment_${String(i).padStart(3, '0')}.ts`);
        text = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${first}\n${segments.join('\n')}\n`;
      }
      return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: text });
    }
    if (observed.failSegments) return route.fulfill({ status: 503, body: 'Temporary synthetic interruption' });
    observed.segments.push(Number(match[1]));
    return route.fulfill({ contentType: 'video/mp2t', body: await readFile(path.join(mediaDirectory, relative)) });
  });
  return observed;
}
