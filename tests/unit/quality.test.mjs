import test from 'node:test';
import assert from 'node:assert/strict';
import { bufferConfig, conversionHeight, effectiveQuality, normalizeChannelQualities, normalizeQuality, normalizeSettings, qualityPlan } from '../../lib/streaming.mjs';

const levels = [
  { height: 2160, bitrate: 16000000 },
  { height: 480, bitrate: 600000 },
  { height: 1080, bitrate: 4000000 },
  { height: 720, bitrate: 2000000 },
];

test('migrates the previous quality values without discarding preferences', () => {
  assert.equal(normalizeQuality('high'), 'source');
  assert.equal(normalizeQuality('low'), '480');
  assert.equal(normalizeQuality(2160), '2160');
  assert.equal(normalizeQuality('invalid'), 'auto');
  assert.equal(normalizeSettings({ quality: 'low', muted: true }).muted, true);
  assert.equal(normalizeSettings(null).quality, 'auto');
});

test('selects by actual resolution, not the order of HLS levels', () => {
  assert.equal(qualityPlan(levels, '720', false).index, 3);
  assert.equal(qualityPlan(levels, '2160', false).index, 0);
  assert.equal(qualityPlan(levels, 'source', false).index, 0);
  assert.equal(qualityPlan(levels, '1440', false).selectedHeight, 1080);
});

test('never invents 4K when the source is HD', () => {
  const plan = qualityPlan([{ height: 720, bitrate: 2000000 }], '2160');
  assert.equal(plan.selectedHeight, 720);
  assert.equal(plan.lowerFallback, true);
  assert.equal(plan.downscale, false);
});

test('detects when a single high-resolution source needs downscaling', () => {
  const plan = qualityPlan([{ height: 1080 }], '480');
  assert.equal(plan.downscale, true);
  assert.equal(plan.requestedHeight, 480);
});

test('prevents adaptive prefix caps from including higher unwanted resolutions', () => {
  assert.equal(qualityPlan(levels, '720', true).automatic, false);
  const sorted = [levels[1], levels[3], levels[2], levels[0]];
  const plan = qualityPlan(sorted, '1080', true);
  assert.equal(plan.automatic, true);
  assert.equal(plan.capping, 2);
});

test('unknown metadata stays unknown instead of being inferred from a label', () => {
  const plan = qualityPlan([{ bitrate: 500000 }, { bitrate: 1000000 }], '2160');
  assert.equal(plan.maxHeight, 0);
  assert.deepEqual(plan.available, []);
  assert.equal(plan.downscale, false);
  assert.equal(qualityPlan([], '1080').index, -1);
});

test('per-channel preferences override global values and support inheritance', () => {
  const overrides = normalizeChannelQualities({ 'ch-a': '720', 'ch-b': 'inherit', bad: '2160' });
  assert.deepEqual(overrides, { 'ch-a': '720' });
  assert.equal(effectiveQuality('2160', overrides, 'ch-a'), '720');
  assert.equal(effectiveQuality('2160', overrides, 'ch-b'), '2160');
  assert.deepEqual(normalizeChannelQualities(null), {});
});

test('conversion limits are explicit and higher than the old fixed 720p cap', () => {
  assert.equal(conversionHeight('1080', 1080), 1080);
  assert.equal(conversionHeight('2160', 1080), 1080);
  assert.equal(conversionHeight('2160', 2160), 2160);
  assert.equal(conversionHeight('480', 1080), 480);
  assert.equal(conversionHeight('auto', 1080), 720);
});

test('buffer profiles are bounded in time and memory', () => {
  assert.equal(bufferConfig('fast').liveSyncDurationCount, 2);
  assert.equal(bufferConfig('stable').liveSyncDurationCount, 4);
  assert.ok(bufferConfig('stable', 25000000).maxBufferLength < 36);
  assert.ok(bufferConfig('stable').maxBufferSize <= 32 * 1024 * 1024);
  assert.equal(bufferConfig('unknown').maxBufferLength, 24);
  assert.equal(bufferConfig('fast').maxMaxBufferLength, 12);
  assert.equal(bufferConfig('stable').maxMaxBufferLength, 36);
});
