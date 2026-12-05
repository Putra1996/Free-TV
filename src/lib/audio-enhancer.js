// Peningkatan audio berbasis Web Audio API: kompresi dinamis, EQ, dan pelebarkan
// stereo. Ini pemrosesan spasial di perangkat — bukan dekode Dolby Atmos asli.
// Atmos/E-AC-3 hanya bisa diputar jika perangkat (TV/soundbar) mendukungnya, dan
// pada mode "Normal" (off) jalur audio asli dibiarkan utuh agar perangkat yang
// mendukung Atmos bisa meneruskannya tanpa diubah.

export const AUDIO_FX_PRESETS = Object.freeze([
  { id: 'off', label: 'Normal', short: 'Normal' },
  { id: 'spatial', label: 'Spasial (3D luas)', short: 'Spasial' },
  { id: 'cinema', label: 'Bioskop (bass & dialog)', short: 'Bioskop' },
  { id: 'night', label: 'Malam (volume rata)', short: 'Malam' },
]);

export const AUDIO_FX_PRESET_PARAMS = Object.freeze({
  off: { master: 1, low: 0, presence: 0, high: 0, threshold: -24, ratio: 1, knee: 30, width: 0, delaySeconds: 0, cross: 0 },
  spatial: { master: 1.05, low: 3, presence: 2, high: 2.5, threshold: -26, ratio: 2, knee: 24, width: 1, delaySeconds: 0.011, cross: 0.22 },
  cinema: { master: 1.1, low: 5, presence: 1.5, high: 1, threshold: -30, ratio: 3, knee: 18, width: 0.6, delaySeconds: 0.007, cross: 0.12 },
  night: { master: 1.2, low: -3, presence: 2, high: 1, threshold: -42, ratio: 7, knee: 12, width: 0, delaySeconds: 0, cross: 0 },
});

export function audioFxLabel(id) {
  return AUDIO_FX_PRESETS.find(preset => preset.id === id)?.short || 'Normal';
}

export function nextAudioFxPreset(id) {
  const index = AUDIO_FX_PRESETS.findIndex(preset => preset.id === id);
  return AUDIO_FX_PRESETS[(index + 1) % AUDIO_FX_PRESETS.length].id;
}

// Rangkaian node dibuat terpisah supaya bisa diuji dengan AudioContext tiruan.
export function buildAudioFxGraph(context) {
  const gainParam = value => ({ value, setTargetAtTime(next) { this.value = next; } });

  const master = context.createGain();
  master.gain = gainParam(1);

  const low = context.createBiquadFilter();
  low.type = 'lowshelf';
  low.frequency = { value: 120 };
  low.gain = { value: 0, setTargetAtTime(next) { this.value = next; } };

  const presence = context.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency = { value: 2600 };
  presence.Q = { value: 0.9 };
  presence.gain = { value: 0, setTargetAtTime(next) { this.value = next; } };

  const high = context.createBiquadFilter();
  high.type = 'highshelf';
  high.frequency = { value: 9000 };
  high.gain = { value: 0, setTargetAtTime(next) { this.value = next; } };

  const compressor = context.createDynamicsCompressor();
  compressor.threshold = { value: -24, setTargetAtTime(next) { this.value = next; } };
  compressor.ratio = { value: 1, setTargetAtTime(next) { this.value = next; } };
  compressor.knee = { value: 30 };
  compressor.attack = { value: 0.006 };
  compressor.release = { value: 0.24 };

  const splitter = context.createChannelSplitter(2);
  const merger = context.createChannelMerger(2);
  const leftDelay = context.createDelay(0.06);
  const rightDelay = context.createDelay(0.06);
  const crossLeft = context.createGain();
  const crossRight = context.createGain();
  crossLeft.gain = { value: 0, setTargetAtTime(next) { this.value = next; } };
  crossRight.gain = { value: 0, setTargetAtTime(next) { this.value = next; } };

  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;

  master.connect(compressor);
  compressor.connect(low);
  low.connect(presence);
  presence.connect(high);
  high.connect(context.destination);
  high.connect(analyser);

  // Jalur pelebar stereo: tiap kanal disalin (tertunda) ke kanal seberang.
  high.connect(splitter);
  splitter.connect(leftDelay, 0);
  splitter.connect(rightDelay, 1);
  leftDelay.connect(crossRight);
  rightDelay.connect(crossLeft);
  crossLeft.connect(merger, 0, 0);
  crossRight.connect(merger, 0, 1);
  merger.connect(context.destination);

  return { master, low, presence, high, compressor, splitter, merger, leftDelay, rightDelay, crossLeft, crossRight, analyser };
}

export function applyAudioFxPreset(nodes, presetId = 'spatial') {
  const params = AUDIO_FX_PRESET_PARAMS[presetId] || AUDIO_FX_PRESET_PARAMS.off;
  const set = (param, value) => {
    if (!param) return;
    if (typeof param.setTargetAtTime === 'function') param.setTargetAtTime(value, 0, 0.05);
    else param.value = value;
  };
  set(nodes.master.gain, params.master);
  set(nodes.low.gain, params.low);
  set(nodes.presence.gain, params.presence);
  set(nodes.high.gain, params.high);
  set(nodes.compressor.threshold, params.threshold);
  set(nodes.compressor.ratio, params.ratio);
  set(nodes.compressor.knee, params.knee);
  set(nodes.crossLeft.gain, params.cross * params.width);
  set(nodes.crossRight.gain, params.cross * params.width);
  set(nodes.leftDelay.delayTime, params.width ? params.delaySeconds : 0);
  set(nodes.rightDelay.delayTime, params.width ? params.delaySeconds : 0);
  return params;
}

export function createAudioEnhancer(video, { contextCtor = globalThis.AudioContext || globalThis.webkitAudioContext } = {}) {
  if (!video || !contextCtor) throw new Error('AudioContext tidak tersedia di browser ini.');
  let context = null;
  let source = null;
  let nodes = null;
  let preset = 'off';
  let disposed = false;

  const ensureGraph = () => {
    if (nodes) return nodes;
    context = context || new contextCtor({ latencyHint: 'playback' });
    source = context.createMediaElementSource(video);
    nodes = buildAudioFxGraph(context);
    source.connect(nodes.master);
    return nodes;
  };

  return {
    get preset() { return preset; },
    get contextState() { return context?.state || 'suspended'; },
    setPreset(id) {
      if (disposed) return null;
      preset = AUDIO_FX_PRESET_PARAMS[id] ? id : 'off';
      const graph = ensureGraph();
      if (typeof context.resume === 'function' && context.state === 'suspended') context.resume().catch(() => {});
      return applyAudioFxPreset(graph, preset);
    },
    // True bila jalur audio hening padahal video sedang berjalan: penanda bahwa
    // sumber menolak MediaElementSource (CORS) sehingga efek harus dimatikan.
    isSilent() {
      if (!nodes?.analyser || typeof nodes.analyser.getFloatTimeDomainData !== 'function') return false;
      const buffer = new Float32Array(nodes.analyser.fftSize || 1024);
      nodes.analyser.getFloatTimeDomainData(buffer);
      let peak = 0;
      for (let i = 0; i < buffer.length; i += 1) peak = Math.max(peak, Math.abs(buffer[i]));
      return peak < 0.0005;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { source?.disconnect(); } catch {}
      try { nodes?.master?.disconnect(); } catch {}
      try { nodes?.high?.disconnect(); } catch {}
      try { nodes?.merger?.disconnect(); } catch {}
      try { nodes?.analyser?.disconnect(); } catch {}
      try { context?.close?.(); } catch {}
      nodes = null;
      source = null;
      context = null;
    },
  };
}
