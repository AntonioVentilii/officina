// The saved look and theme apply before first paint, so a reload never flashes another look; with
// none saved, the default look (the first of LOOKS) does. A file, not an inline script, so the
// board's hash-based Content Security Policy lets it run. The keys and looks mirror LOOK_KEY and
// LOOKS (src/lib/state/look.svelte.ts) and THEME_KEY (routes/+layout.svelte).
try {
  var look = localStorage.getItem('officina.look');
  document.documentElement.dataset.look =
    look === 'modernista' || look === 'tecnica' ? look : 'fucina';
  var theme = localStorage.getItem('officina.theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
} catch (error) {}

// The browser's own bar starts in the page's colour as well, read from the styles of app.html; from
// there routes/+layout.svelte keeps it in step.
var ground = getComputedStyle(document.documentElement).backgroundColor;
document.querySelectorAll('meta[name="theme-color"]').forEach(function (bar) {
  bar.setAttribute('content', ground);
});
