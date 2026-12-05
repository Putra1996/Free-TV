// Pengatur tampil-sembunyi otomatis yang dipakai daftar saluran (dan bisa
// dipakai ulang elemen lain): tampil saat ada interaksi, sembunyi setelah
// beberapa detik tanpa interaksi, dan bisa ditahan (hold) selama pengguna
// berfokus atau mengetik di dalamnya.

export function createIdleHider({
  hideAfterMs = 6000,
  throttleMs = 400,
  onChange = () => {},
  now = () => Date.now(),
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = timer => clearTimeout(timer),
} = {}) {
  let timer = null;
  let lastWake = 0;
  let eligible = false;
  let held = false;
  let visible = true;
  let disposed = false;

  const clear = () => {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  };

  const setVisible = next => {
    if (visible === next) return;
    visible = next;
    onChange(next);
  };

  const arm = () => {
    clear();
    if (disposed) return;
    if (!eligible || held) { setVisible(true); return; }
    timer = setTimer(() => {
      timer = null;
      if (!held) setVisible(false);
    }, hideAfterMs);
  };

  return {
    get visible() { return visible; },
    get armed() { return timer !== null; },
    get eligible() { return eligible; },
    get held() { return held; },
    // Kursor bergerak / layar disentuh / tombol ditekan.
    wake() {
      if (disposed) return;
      setVisible(true);
      const stamp = now();
      if (stamp - lastWake < throttleMs) return;
      lastWake = stamp;
      arm();
    },
    // Hanya menyembunyi saat siaran benar-benar berjalan.
    setEligible(next) {
      if (disposed) return;
      eligible = Boolean(next);
      arm();
    },
    // Ditahan selama pengguna berfokus/mengetik di dalam panel.
    hold(next) {
      if (disposed) return;
      held = Boolean(next);
      arm();
    },
    hideNow() {
      if (disposed) return;
      clear();
      setVisible(false);
    },
    showNow() {
      if (disposed) return;
      setVisible(true);
      arm();
    },
    dispose() {
      disposed = true;
      clear();
    },
  };
}
