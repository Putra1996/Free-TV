import { useCallback, useEffect, useRef, useState } from 'react';
import { GUIDE_MAX_BYTES, GUIDE_URL, GUIDE_WINDOW_MS, parseXmltvGuide } from '../../lib/programme-guide.mjs';
import { getSameOriginEdgeRelayUrl } from './https-relay.js';
import { isStaticHost } from './runtime.js';

const REFRESH_MS = 30 * 60 * 1000;
const EXPIRE_MS = 3 * 60 * 60 * 1000;

async function readLimited(response) {
  const length = Number(response.headers.get('content-length'));
  if (length > GUIDE_MAX_BYTES) throw new Error('Panduan terlalu besar.');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > GUIDE_MAX_BYTES) throw new Error('Panduan terlalu besar.');
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = '';
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > GUIDE_MAX_BYTES) throw new Error('Panduan terlalu besar.');
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function fetchGuide(signal) {
  const edge = getSameOriginEdgeRelayUrl();
  // Node has a fixed-source, size-limited endpoint. Static hosting can fetch
  // the CORS-enabled XML directly; Vercel also has its same-origin edge relay.
  const targets = [
    ...(!isStaticHost() ? ['/api/guide'] : []),
    GUIDE_URL,
    ...(edge ? [`${edge}?url=${encodeURIComponent(GUIDE_URL)}&rewrite=0`] : []),
  ];
  let lastError;
  for (const target of targets) {
    if (signal.aborted) throw new DOMException('Dibatalkan', 'AbortError');
    const attempt = new AbortController();
    const abortAttempt = () => attempt.abort();
    signal.addEventListener('abort', abortAttempt, { once: true });
    const timeout = setTimeout(abortAttempt, 8000);
    try {
      const response = await fetch(target, { signal: attempt.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error(`Sumber panduan HTTP ${response.status}`);
      const text = await readLimited(response);
      return await parseXmltvGuide(text);
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abortAttempt);
    }
  }
  throw lastError || new Error('Panduan tidak dapat dimuat.');
}

export function guideCoverage(state, now = Date.now()) {
  if (!state?.guide) return state?.loading ? 'loading' : 'unavailable';
  if (!state.fetchedAt || now - state.fetchedAt > EXPIRE_MS || (state.guide.latestEnd && state.guide.latestEnd <= now)) return 'stale';
  if (!state.guide.latestEnd || !state.guide.earliestStart || state.guide.earliestStart > now + GUIDE_WINDOW_MS) return 'unavailable';
  return 'ready';
}

export function useProgrammeGuide() {
  const [state, setState] = useState({ guide: null, fetchedAt: 0, loading: true, error: '' });
  const controllerRef = useRef(null);
  const lastFetchRef = useRef(0);
  const mountedRef = useRef(false);
  const refresh = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState(previous => ({ ...previous, loading: true, error: '' }));
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const guide = await fetchGuide(controller.signal);
      if (!controller.signal.aborted && mountedRef.current) {
        const fetchedAt = Date.now();
        lastFetchRef.current = fetchedAt;
        setState({ guide, fetchedAt, loading: false, error: '' });
      }
    } catch (error) {
      if (mountedRef.current && controllerRef.current === controller) {
        // Never serve a previously cached schedule as current on a failed refresh.
        setState({ guide: null, fetchedAt: 0, loading: false, error: error?.name === 'AbortError' ? 'Sumber jadwal terlalu lama merespons.' : 'Panduan jadwal tidak dapat dimuat.' });
      }
    } finally {
      clearTimeout(timer);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    // Jadwal (EPG) bisa berupa payload besar; muat setelah halaman sempat
    // tampil supaya pembukaan pertama ringan dan RAM tidak melonjak.
    const idleHandle = typeof globalThis.requestIdleCallback === 'function'
      ? globalThis.requestIdleCallback(() => refresh(), { timeout: 2500 })
      : setTimeout(() => refresh(), 1200);
    const interval = setInterval(() => { if (document.visibilityState !== 'hidden') refresh(); }, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > REFRESH_MS) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mountedRef.current = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      if (typeof globalThis.cancelIdleCallback === 'function' && typeof idleHandle === 'number') globalThis.cancelIdleCallback(idleHandle);
      else clearTimeout(idleHandle);
      controllerRef.current?.abort();
    };
  }, [refresh]);
  return { ...state, refresh };
}
