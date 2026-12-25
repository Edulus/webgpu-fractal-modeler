// big-screen.js — nothing but the shape, for a television or a projector.
//
// Fills the screen, keeps it awake and hides every control. A tap on the picture brings the
// controls back, and another puts them away; Escape, or the button again, ends it.
// The page hides things by the class 'bare' on the body, and 'big' says the mode is on.

const TAP = { ms: 400, px: 10 };   // longer, or further, is a drag

export function createBigScreen({ onChange = () => {} } = {}) {
  const { body, documentElement: root } = document;
  let on = false, lock = null, down = null, tapped = 0;

  const show = (bare) => { body.classList.toggle('bare', bare); onChange({ on, bare }); };
  // The system lets go of the lock whenever the page is out of sight.
  const stayAwake = async () => {
    if (!on || document.hidden || lock) return;
    try {
      const got = await navigator.wakeLock.request('screen');
      if (!on) { got.release(); return; }
      lock = got;
      got.addEventListener('release', () => { if (lock === got) lock = null; });
    } catch (_) { /* not offered, or the battery is low */ }
  };
  const enter = async () => {
    if (on) return;
    on = true;
    body.classList.add('big');
    show(true);
    stayAwake();
    // Where a page may not fill the screen, such as an iPhone, it still hides the controls.
    try { await root.requestFullscreen({ navigationUI: 'hide' }); } catch (_) { /* as it is */ }
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  const leave = () => {
    if (!on) return;
    on = false;
    clearTimeout(tapped);
    body.classList.remove('big');
    show(false);
    lock?.release();
    lock = null;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };

  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) leave(); });
  document.addEventListener('visibilitychange', stayAwake);
  addEventListener('keydown', (e) => {
    if (!on || e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();   // or it would close Discover as well
    leave();
  }, true);
  const ours = (e) => on && (body.classList.contains('bare') || e.target.id === 'bg' || e.target === body || e.target === root);
  addEventListener('pointerdown', (e) => { down = ours(e) && e.isPrimary ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null; }, true);
  addEventListener('pointerup', (e) => {
    const from = down;
    down = null;
    if (!from || !on || e.timeStamp - from.at > TAP.ms || Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP.px) return;
    // Two quick taps mean something else to the picture, so wait to see if there is another.
    const second = tapped;
    clearTimeout(tapped);
    tapped = second ? 0 : setTimeout(() => { tapped = 0; if (on) show(!body.classList.contains('bare')); }, 300);
  }, true);

  return { toggle: () => (on ? leave() : enter()), get on() { return on; } };
}
