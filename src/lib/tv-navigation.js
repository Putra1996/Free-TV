const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const LEGACY_KEYS = { 8: 'Backspace', 13: 'Enter', 27: 'Escape', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown' };

// Older smart-TV webviews often expose only the legacy numeric key code.
export function remoteKey(event) {
  const key = event.key || '';
  if (key && key !== 'Unidentified') return key;
  const code = event.keyCode || event.which;
  if (code >= 48 && code <= 57) return String(code - 48);
  if (code >= 96 && code <= 105) return String(code - 96);
  return LEGACY_KEYS[code] || key;
}

export function isTextEntry(target) {
  return Boolean(typeof Element !== 'undefined' && target instanceof Element && (target.matches('input, textarea, select') || target.isContentEditable));
}

export function isRemoteBack(event) {
  const key = remoteKey(event);
  const code = event.keyCode || event.which;
  return key === 'Escape' || key === 'BrowserBack' || key === 'GoBack' || key === 'Back'
    || code === 10009 || code === 461 || code === 4 || (key === 'Backspace' && !isTextEntry(event.target));
}

function usesNativeArrowKeys(target, key) {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  // Keep horizontal arrows for volume adjustment, but allow a D-pad to leave
  // the slider vertically. Text editing and select menus keep their native keys.
  if (target.matches('input[type="range"]')) return key === 'ArrowLeft' || key === 'ArrowRight';
  return isTextEntry(target);
}

// The nearest item in the requested direction, with a penalty for crossing
// rows/columns. Keeping this geometry-based makes it work for grids, toolbars,
// sidebars and dialogs without assuming any particular TV resolution.
export function findSpatialTarget(origin, candidates, direction) {
  if (!ARROWS.has(direction)) return null;
  const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight';
  const positive = direction === 'ArrowRight' || direction === 'ArrowDown';
  const center = rect => ({ x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 });
  const source = center(origin);
  let best = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    const rect = candidate.rect;
    const point = center(rect);
    const primary = horizontal ? point.x - source.x : point.y - source.y;
    if ((positive ? primary : -primary) <= 1) continue;
    const crossGap = horizontal
      ? Math.max(0, rect.top - origin.bottom, origin.top - rect.bottom)
      : Math.max(0, rect.left - origin.right, origin.left - rect.right);
    const alongGap = horizontal
      ? (positive ? Math.max(0, rect.left - origin.right) : Math.max(0, origin.left - rect.right))
      : (positive ? Math.max(0, rect.top - origin.bottom) : Math.max(0, origin.top - rect.bottom));
    const crossOffset = horizontal ? Math.abs(point.y - source.y) : Math.abs(point.x - source.x);
    const score = alongGap + crossGap * 2 + crossOffset * 0.15;
    if (score < bestScore) { best = candidate.element; bestScore = score; }
  }
  return best;
}

function visible(element) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function activeScope() {
  const fullscreen = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement;
  if (fullscreen) return fullscreen;
  const fallback = document.querySelector('.video-stage.is-viewport-fullscreen');
  if (fallback) return fallback;
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
  return dialogs.at(-1) || document;
}

function registerOptionalTvKeys() {
  const input = globalThis.tizen?.tvinputdevice;
  if (typeof input?.registerKey !== 'function') return () => {};
  const registered = [];
  for (const name of ['ChannelUp', 'ChannelDown', 'MediaPlay', 'MediaStop', 'MediaPlayPause', 'VolumeUp', 'VolumeDown', 'VolumeMute']) {
    try { input.registerKey(name); registered.push(name); } catch { /* A webview or privilege may not expose every optional key. */ }
  }
  return () => {
    if (typeof input.unregisterKey !== 'function') return;
    for (const name of registered) { try { input.unregisterKey(name); } catch {} }
  };
}

export function installTvNavigation() {
  const unregister = registerOptionalTvKeys();
  const keydown = event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const key = remoteKey(event);
    const legacyEnter = key === 'Enter' && (!event.key || event.key === 'Unidentified');
    if ((['Select', 'OK', 'Accept'].includes(key) || legacyEnter) && !document.querySelector('.video-zap-osd')) {
      const focused = document.activeElement;
      if (focused instanceof Element && !isTextEntry(focused) && focused.matches('button, a[href], [role="button"]')) {
        event.preventDefault();
        focused.click();
      }
      return;
    }
    if (!ARROWS.has(key) || usesNativeArrowKeys(event.target, key)) return;
    const scope = activeScope();
    const elements = [...scope.querySelectorAll(FOCUSABLE)].filter(visible);
    if (!elements.length) return;
    const focused = document.activeElement;
    let next;
    if (!(focused instanceof Element) || !scope.contains(focused) || !elements.includes(focused) || !visible(focused)) {
      next = elements.find(element => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
      }) || elements[0];
    } else {
      next = findSpatialTarget(focused.getBoundingClientRect(), elements.filter(element => element !== focused).map(element => ({ element, rect: element.getBoundingClientRect() })), key);
    }
    if (!next) return;
    event.preventDefault();
    document.documentElement.dataset.tvNavigation = 'true';
    next.focus();
  };
  const pointer = () => { delete document.documentElement.dataset.tvNavigation; };
  document.addEventListener('keydown', keydown);
  document.addEventListener('pointerdown', pointer);
  return () => {
    document.removeEventListener('keydown', keydown);
    document.removeEventListener('pointerdown', pointer);
    unregister();
    delete document.documentElement.dataset.tvNavigation;
  };
}
