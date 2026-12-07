// Audit kesehatan kanal: memisahkan masalah SERVER/UPSTREAM dari BUG APLIKASI.
//
// Bagian klasifikasi, orkestrasi, dan ekspor laporan sengaja murni (tanpa
// jaringan) supaya bisa diuji; pemeriksaan jaringan ada di inspectChannelStream
// yang memakai jembatan relay yang sama dengan pemutar.

export const AUDIT_BUCKETS = ['online', 'server', 'rights', 'network', 'relay', 'app', 'unknown'];

export const AUDIT_BUCKET_META = {
  online: { label: 'Online', group: 'ok', hint: 'Playlist dan segmen pertama terbaca.' },
  server: { label: 'Server mati', group: 'server', hint: 'Host sumber menolak atau tidak merespons (4xx/5xx/timeout). Bukan bug aplikasi.' },
  rights: { label: 'Dibatasi penyedia', group: 'server', hint: 'Hak siar, DRM, atau encoder lama memblokir isi. Aplikasi sengaja tidak melewatinya.' },
  network: { label: 'Jaringan perangkat', group: 'app', hint: 'Permintaan langsung diblokir jaringan/ISP/DNS perangkat Anda — bukan server mati.' },
  relay: { label: 'Relay aplikasi', group: 'app', hint: 'Relay bantuan (Worker/Vercel) gagal: kuota 429, 5xx, atau CORS. Ini bagian aplikasi.' },
  app: { label: 'Bug aplikasi', group: 'app', hint: 'Sumber membalas, tetapi aplikasi gagal memvalidasi manifest atau segmen.' },
  unknown: { label: 'Belum pasti', group: 'unknown', hint: 'Bukti belum cukup untuk memutuskan.' },
};

const RIGHTS_CODES = new Set([
  'hls-drm',
  'oxygen-rights-blackout',
  'oxygen-legacy-encoder',
  'catalog-identity-conflict',
]);

const RELAY_GATEWAY_ID_RE = /^(?:custom|edge-relay(?:-backup)?|extra-relay-\d+)$/;

export function bucketGroup(bucket = 'unknown') {
  return AUDIT_BUCKET_META[bucket]?.group || 'unknown';
}

export function bucketLabel(bucket = 'unknown') {
  return AUDIT_BUCKET_META[bucket]?.label || 'Belum pasti';
}

// Terjemahkan hasil pemeriksaan mentah menjadi kategori yang bisa ditindak.
export function classifyAuditOutcome(outcome = {}) {
  const status = outcome.status || 'unknown';
  if (status === 'online') return 'online';
  const code = String(outcome.code || '');
  const httpStatus = Number(outcome.httpStatus || outcome.statusCode || 0);
  const via = String(outcome.via || '');
  if (code && RIGHTS_CODES.has(code)) return 'rights';
  if (outcome.relayFailed) return 'relay';
  if (RELAY_GATEWAY_ID_RE.test(via)) {
    if (httpStatus === 429 || httpStatus >= 500) return 'relay';
    if (!httpStatus && ['TypeError', 'AbortError'].includes(String(outcome.errorName || ''))) return 'relay';
  }
  if (httpStatus >= 400) return 'server';
  if (!httpStatus) return via === 'direct' || via === 'https-upgrade' ? 'network' : 'unknown';
  return 'app';
}

export function describeAuditOutcome(outcome = {}) {
  const parts = [];
  if (outcome.statusCode) parts.push(`HTTP ${outcome.statusCode}`);
  if (outcome.via) parts.push(`via ${outcome.via}`);
  if (outcome.detail) parts.push(outcome.detail);
  return parts.join(' · ');
}

export function createAuditRow(channel = {}, outcome = {}) {
  const bucket = classifyAuditOutcome(outcome);
  return {
    id: channel.id || '',
    name: channel.name || channel.tvgName || 'Tanpa nama',
    group: channel.group || channel.category || '',
    url: channel.url || '',
    bucket,
    bucketLabel: bucketLabel(bucket),
    side: bucketGroup(bucket),
    statusCode: Number(outcome.statusCode || 0),
    via: outcome.via || '',
    code: outcome.code || '',
    detail: outcome.detail || AUDIT_BUCKET_META[bucket]?.hint || '',
    durationMs: Number(outcome.durationMs || 0),
  };
}

// Jalankan pemeriksaan dengan batas konkurensi, dedupe URL, dan progres.
// `inspect(channel)` boleh mengembalikan objek apa pun yang dipahami
// classifyAuditOutcome. Fungsi ini tidak pernah melempar karena satu kanal gagal.
export async function auditChannels({
  channels = [],
  inspect,
  concurrency = 3,
  onProgress = () => {},
  signal = null,
} = {}) {
  const list = (Array.isArray(channels) ? channels : []).filter(channel => channel && channel.url);
  const total = list.length;
  const results = new Array(total).fill(null);
  const shared = new Map();
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, 8));
  let cursor = 0;
  let done = 0;
  onProgress({ done, total, current: null, results: [] });

  const checkAbort = () => {
    if (signal?.aborted) throw Object.assign(new Error('Audit dihentikan.'), { name: 'AbortError' });
  };

  async function worker() {
    while (cursor < total) {
      checkAbort();
      const index = cursor++;
      const channel = list[index];
      let outcome;
      try {
        if (!shared.has(channel.url)) {
          shared.set(channel.url, Promise.resolve().then(() => inspect(channel)).catch(error => ({
            status: 'offline',
            statusCode: Number(error?.status || 0),
            via: error?.via || '',
            code: error?.code || '',
            errorName: error?.name || 'Error',
            detail: error?.message || 'Pemeriksaan gagal.',
          })));
        }
        outcome = await shared.get(channel.url);
      } catch (error) {
        outcome = { status: 'offline', statusCode: 0, errorName: error?.name || 'Error', detail: error?.message || 'Pemeriksaan gagal.' };
      }
      results[index] = createAuditRow(channel, outcome || {});
      done += 1;
      onProgress({ done, total, current: channel, results: results.filter(Boolean) });
    }
  }

  const runners = Array.from({ length: Math.min(limit, total) }, () => worker());
  try {
    await Promise.all(runners);
  } catch (error) {
    if (error?.name !== 'AbortError') throw error;
  }
  return results.filter(Boolean);
}

export function summarizeAudit(rows = []) {
  const summary = { total: rows.length, online: 0, server: 0, rights: 0, network: 0, relay: 0, app: 0, unknown: 0 };
  for (const row of rows) {
    const bucket = AUDIT_BUCKET_META[row?.bucket] ? row.bucket : 'unknown';
    summary[bucket] += 1;
  }
  summary.serverSide = summary.server + summary.rights;
  summary.appSide = summary.relay + summary.app;
  summary.offline = summary.total - summary.online;
  summary.playablePercent = summary.total ? Math.round((summary.online / summary.total) * 100) : 0;
  return summary;
}

export function auditSummarySentence(rows = []) {
  const s = summarizeAudit(rows);
  if (!s.total) return 'Belum ada kanal yang diperiksa.';
  const parts = [`${s.online} online`];
  if (s.server) parts.push(`${s.server} server mati`);
  if (s.rights) parts.push(`${s.rights} dibatasi penyedia`);
  if (s.network) parts.push(`${s.network} jaringan perangkat`);
  if (s.relay) parts.push(`${s.relay} relay aplikasi`);
  if (s.app) parts.push(`${s.app} bug aplikasi`);
  if (s.unknown) parts.push(`${s.unknown} belum pasti`);
  return `Diperiksa ${s.total} kanal: ${parts.join(', ')}.`;
}

const isAppSide = row => bucketGroup(row?.bucket) === 'app';

export function auditProblems(rows = []) {
  return rows
    .filter(row => row && row.bucket !== 'online')
    .sort((a, b) => {
      const rank = bucket => (isAppSide(bucket) ? 0 : 1);
      const byRank = rank(a.bucket) - rank(b.bucket);
      if (byRank) return byRank;
      return String(a.name).localeCompare(String(b.name), 'id');
    });
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function auditRowsToCsv(rows = []) {
  const header = ['Kanal', 'Grup', 'Kategori', 'Sisi', 'HTTP', 'Via', 'Detail', 'URL'];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push([
      row.name,
      row.group,
      row.bucketLabel || bucketLabel(row.bucket),
      bucketGroup(row.bucket),
      row.statusCode || '',
      row.via || '',
      row.detail || '',
      row.url,
    ].map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function auditReportJSON(rows = [], meta = {}) {
  return JSON.stringify({
    generatedAt: meta.generatedAt || new Date().toISOString(),
    summary: summarizeAudit(rows),
    rows,
  }, null, 2);
}

// ---------------------------------------------------------------------------
// Pemeriksaan jaringan nyata: playlist → varian → segmen pertama.
// Klasifikasi "online" hanya diberikan bila segmen media benar-benar terunduh,
// karena playlist yang hidup bisa tetap menyajikan segmen 403/kedaluwarsa.
// ---------------------------------------------------------------------------

function firstPlaylistUri(text = '', baseUrl = '') {
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    try { return new URL(trimmed, baseUrl).href; } catch { return ''; }
  }
  return '';
}

function hasVariantStream(text = '') {
  return /#EXT-X-STREAM-INF/i.test(String(text));
}

function mediaLooksValid(text = '') {
  const body = String(text);
  return body.trimStart().startsWith('#EXTM3U') && /#EXTINF|#EXT-X-TARGETDURATION|#EXT-X-MEDIA-SEQUENCE/i.test(body);
}

async function readHead(response, limit = 1) {
  if (response?.body?.getReader) {
    const reader = response.body.getReader();
    try {
      const { value } = await reader.read();
      if (!value || !value.byteLength) return { byteCount: 0, firstByte: -1, text: '' };
      return {
        byteCount: value.byteLength,
        firstByte: value[0],
        text: limit > 1 ? new TextDecoder().decode(value.subarray(0, 2048)) : '',
      };
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  if (typeof response?.arrayBuffer === 'function') {
    const buf = await response.arrayBuffer();
    const bytes = new Uint8Array(buf);
    return { byteCount: bytes.byteLength, firstByte: bytes.length ? bytes[0] : -1, text: '' };
  }
  return { byteCount: 0, firstByte: -1, text: '' };
}

export async function inspectChannelStream(channel = {}, { fetchImpl = globalThis.fetch, timeoutMs = 9000, signal = null } = {}) {
  const started = (globalThis.performance?.now?.() ?? Date.now());
  const finish = outcome => ({
    code: '',
    via: '',
    detail: '',
    ...outcome,
    durationMs: Math.round((globalThis.performance?.now?.() ?? Date.now()) - started),
  });
  const url = channel.url || '';
  if (!url) return finish({ status: 'offline', code: 'no-url', detail: 'Kanal tidak punya URL sumber.' });
  if (channel.drm?.type) {
    return finish({ status: 'offline', code: 'hls-drm', detail: `Dikunci DRM ${channel.drm.type}.` });
  }

  const { fetchResourceViaBridge, unplayableHlsManifest, unplayableHlsUrl } = await import('./https-relay.js');
  const isDash = channel.streamKind === 'dash' || /\.mpd(?:[?#]|$)/i.test(url);
  const baseOptions = {
    signal,
    fetchImpl,
    timeoutMs,
    upstreamHeaders: channel.headers || null,
    allowGateways: true,
  };

  const urlIssue = unplayableHlsUrl(url);
  if (urlIssue) return finish({ status: 'offline', code: urlIssue.code, detail: urlIssue.message });

  try {
    const first = await fetchResourceViaBridge(url, { ...baseOptions, expectManifest: true });
    const via = first.via || 'direct';
    const upstreamUrl = first.upstreamUrl || url;
    const text = String(first.preloadedText || '');

    if (isDash) {
      if (/<MPD[\s>]/i.test(text)) return finish({ status: 'online', via, detail: 'Manifest DASH terbaca.' });
      return finish({ status: 'offline', via, code: 'manifest-invalid', detail: 'Respons bukan manifest DASH.', statusCode: first.response?.status || 0 });
    }

    const issue = unplayableHlsManifest(text, upstreamUrl);
    if (issue) return finish({ status: 'offline', via, code: issue.code, detail: issue.message });

    let mediaText = text;
    let mediaUrl = upstreamUrl;
    if (hasVariantStream(text) && !/#EXTINF/i.test(text)) {
      const variantUrl = firstPlaylistUri(text, upstreamUrl);
      if (!variantUrl) return finish({ status: 'offline', via, code: 'manifest-invalid', detail: 'Master playlist tanpa varian.' });
      const variant = await fetchResourceViaBridge(variantUrl, { ...baseOptions, expectManifest: true, timeoutMs: Math.max(4000, Math.round(timeoutMs * 0.7)) });
      mediaText = String(variant.preloadedText || '');
      mediaUrl = variant.upstreamUrl || variantUrl;
      const variantIssue = unplayableHlsManifest(mediaText, mediaUrl);
      if (variantIssue) return finish({ status: 'offline', via: variant.via || via, code: variantIssue.code, detail: variantIssue.message });
    }

    if (!mediaLooksValid(mediaText)) {
      return finish({ status: 'offline', via, code: 'manifest-invalid', detail: 'Media playlist tidak berisi segmen yang bisa diputar.' });
    }

    const segmentUrl = firstPlaylistUri(mediaText, mediaUrl);
    if (!segmentUrl) {
      return finish({ status: 'offline', via, code: 'manifest-invalid', detail: 'Media playlist tanpa URI segmen.' });
    }

    // Segmen pertama diuji benar-benar terunduh: playlist hidup tidak menjamin
    // CDN menyajikan media (token kedaluwarsa, geo-block, kuota).
    const segment = await fetchResourceViaBridge(segmentUrl, { ...baseOptions, binary: true, timeoutMs: Math.max(6000, timeoutMs) });
    const contentType = String(segment.response?.headers?.get?.('content-type') || '').toLowerCase();
    const head = await readHead(segment.response);
    const binaryMedia = /^(?:video|audio)\//.test(contentType)
      || /application\/(?:octet-stream|mp4|mpegurl)/.test(contentType)
      || head.firstByte === 0x47
      || /ftyp/.test(String(head.text).slice(4, 12));
    if (head.byteCount > 0 && binaryMedia) {
      return finish({ status: 'online', via: segment.via || via, detail: `Segmen pertama OK (${Math.round(head.byteCount / 1024)} KB).`, statusCode: segment.response?.status || 200 });
    }
    if (head.byteCount > 0) {
      return finish({ status: 'offline', via: segment.via || via, code: 'segment-not-media', detail: `Segmen membalas bukan media (${contentType || 'tanpa content-type'}).`, statusCode: segment.response?.status || 200 });
    }
    return finish({ status: 'offline', via: segment.via || via, code: 'segment-empty', detail: 'Segmen pertama kosong.', statusCode: segment.response?.status || 0 });
  } catch (error) {
    return finish({
      status: 'offline',
      statusCode: Number(error?.status || 0),
      via: error?.via || '',
      code: error?.code || '',
      errorName: error?.name || 'Error',
      detail: error?.message || 'Pemeriksaan gagal.',
    });
  }
}
