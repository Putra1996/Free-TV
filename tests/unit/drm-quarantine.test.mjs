import test from 'node:test';
import assert from 'node:assert/strict';
import { isQuarantinedStreamUrl } from '../../lib/playlist.mjs';

test('DASH CENC (Amazon IVS/Nitro) dikenali sebagai ber-DRM', () => {
  assert.equal(isQuarantinedStreamUrl('https://otte.live.fly.ww.aiv-cdn.net/gru-nitro/live/clients/dash/enc/x/out/v1/y/cenc.mpd?amznDtid=AOAGZA014O5RE'), true);
  assert.equal(isQuarantinedStreamUrl('https://live.ll.ww.aiv-cdn.net/OTTB/lhr-nitro/live/clients/dash/enc/wf8usag51e/out/v1/bd3b0c314fff4bb1ab4693358f3cd2d3/cenc.mpd'), true);
});

test('jalur /drm/ dengan berkas media ikut dikarantina', () => {
  assert.equal(isQuarantinedStreamUrl('https://edge3-moblive.yuppcdn.net/drm/smil:nflixdrm.smil/chunklist_b996000.m3u8'), true);
});

test('HLS biasa dan kata "drama" tidak ikut terkarantina', () => {
  assert.equal(isQuarantinedStreamUrl('https://op-flashcon-digdayahd-1.dens.tv/h/h12/index.m3u8'), false);
  assert.equal(isQuarantinedStreamUrl('https://cdn.example.com/drama/index.m3u8'), false);
});
