import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_FX_PRESETS,
  AUDIO_FX_PRESET_PARAMS,
  applyAudioFxPreset,
  audioFxLabel,
  buildAudioFxGraph,
  createAudioEnhancer,
  nextAudioFxPreset,
} from '../../src/lib/audio-enhancer.js';

function param(initial = 0) {
  return { value: initial, setTargetAtTime(next) { this.value = next; } };
}

// AudioContext tiruan: mencatat node yang dibuat dan koneksi antar node.
function fakeContext({ silent = false } = {}) {
  const created = [];
  const connections = [];
  const make = (type, extra = {}) => {
    const node = {
      // `kind` adalah label tetap; `type` dipakai modul untuk jenis filter.
      kind: type,
      connect(target, ...args) { connections.push({ from: type, to: target?.kind || 'destination', args }); return target; },
      disconnect() { connections.push({ from: type, to: 'disconnect' }); },
      ...extra,
    };
    created.push(node);
    return node;
  };
  const context = {
    state: 'running',
    destination: { kind: 'destination' },
    sampleRate: 48000,
    closed: false,
    resume: async () => { context.state = 'running'; },
    close: async () => { context.closed = true; },
    createGain: () => make('gain', { gain: param(1) }),
    createBiquadFilter: () => make('biquad', { frequency: param(1200), Q: param(1), gain: param(0) }),
    createDynamicsCompressor: () => make('compressor', {
      threshold: param(-24), ratio: param(1), knee: param(30), attack: param(0.003), release: param(0.25),
    }),
    createChannelSplitter: () => make('splitter'),
    createChannelMerger: () => make('merger'),
    createDelay: () => make('delay', { delayTime: param(0) }),
    createAnalyser: () => make('analyser', {
      fftSize: 1024,
      getFloatTimeDomainData(buffer) {
        for (let i = 0; i < buffer.length; i += 1) buffer[i] = silent ? 0 : 0.35;
      },
    }),
    createMediaElementSource: () => make('media-element-source'),
    created,
    connections,
  };
  return context;
}

const fakeVideo = { currentTime: 12, paused: false, muted: false };

test('presets are ordered Normal → Spasial → Bioskop → Malam and cycle back to Normal', () => {
  assert.deepEqual(AUDIO_FX_PRESETS.map(preset => preset.id), ['off', 'spatial', 'cinema', 'night']);
  assert.equal(nextAudioFxPreset('off'), 'spatial');
  assert.equal(nextAudioFxPreset('night'), 'off');
  assert.equal(audioFxLabel('cinema'), 'Bioskop');
  assert.equal(audioFxLabel('unknown'), 'Normal');
});

test('the graph wires compressor, EQ, stereo widening and analyser to the destination', () => {
  const context = fakeContext();
  const nodes = buildAudioFxGraph(context);
  const targets = context.connections.map(link => `${link.from}->${link.to}`);
  assert.ok(targets.includes('gain->compressor'), targets.join(','));
  assert.ok(targets.includes('compressor->biquad'));
  assert.ok(targets.includes('biquad->biquad'));
  assert.ok(targets.includes('biquad->destination'));
  assert.ok(targets.includes('biquad->analyser'));
  assert.ok(targets.includes('splitter->delay'));
  assert.ok(targets.includes('merger->destination'));
  for (const key of ['master', 'low', 'presence', 'high', 'compressor', 'splitter', 'merger', 'leftDelay', 'rightDelay', 'crossLeft', 'crossRight', 'analyser']) {
    assert.ok(nodes[key], `node ${key} harus ada`);
  }
});

test('each preset applies distinct EQ, compression and stereo width', () => {
  const context = fakeContext();
  const nodes = buildAudioFxGraph(context);

  applyAudioFxPreset(nodes, 'spatial');
  assert.equal(nodes.low.gain.value, AUDIO_FX_PRESET_PARAMS.spatial.low);
  assert.ok(nodes.crossLeft.gain.value > 0, 'mode spasial melebarkan stereo');
  assert.ok(nodes.leftDelay.delayTime.value > 0);

  applyAudioFxPreset(nodes, 'night');
  assert.ok(nodes.compressor.ratio.value > AUDIO_FX_PRESET_PARAMS.cinema.ratio, 'mode malam kompresi lebih kuat');
  assert.equal(nodes.crossLeft.gain.value, 0, 'mode malam tanpa pelebaran');
  assert.equal(nodes.leftDelay.delayTime.value, 0);

  applyAudioFxPreset(nodes, 'off');
  assert.equal(nodes.master.gain.value, 1);
  assert.equal(nodes.compressor.ratio.value, 1);
});

test('enhancer reuses one MediaElementSource and closes the context on dispose', async () => {
  const context = fakeContext();
  const enhancer = createAudioEnhancer(fakeVideo, { contextCtor: function FakeAudioContext() { return context; } });

  enhancer.setPreset('spatial');
  enhancer.setPreset('cinema');
  const sources = context.created.filter(node => node.kind === 'media-element-source');
  assert.equal(sources.length, 1, 'hanya satu MediaElementSource per elemen video');
  assert.equal(context.created.filter(node => node.kind === 'compressor').length, 1);
  assert.equal(enhancer.preset, 'cinema');

  enhancer.dispose();
  assert.equal(context.closed, true);
});

test('silence detection flags CORS-tainted audio so the player can fall back', () => {
  const loudContext = fakeContext({ silent: false });
  const loud = createAudioEnhancer(fakeVideo, { contextCtor: function Loud() { return loudContext; } });
  loud.setPreset('spatial');
  assert.equal(loud.isSilent(), false);

  const quietContext = fakeContext({ silent: true });
  const quiet = createAudioEnhancer(fakeVideo, { contextCtor: function Quiet() { return quietContext; } });
  quiet.setPreset('spatial');
  assert.equal(quiet.isSilent(), true);
});
