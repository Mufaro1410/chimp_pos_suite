/** Fades out the start-up splash in index.html once the app has drawn, after a short minimum so the chimp is seen. */
const MIN_MS = 1300;

export function hideSplash() {
  const el = document.getElementById('splash');
  if (!el) return;
  // browser tests (navigator.webdriver) and reduced motion skip the wait
  const quick = navigator.webdriver || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const wait = quick ? 0 : Math.max(0, MIN_MS - performance.now());
  window.setTimeout(() => {
    el.classList.add('done');
    window.setTimeout(() => el.remove(), 400);
  }, wait);
}
