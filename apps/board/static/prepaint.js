// The saved look and theme apply before first paint, so a reload shows no other look first. With none
// saved the default look (the first of LOOKS) does, and a project with a look of its own takes over
// once it has loaded. A file, not an inline script, so the board's hash-based Content Security
// Policy lets it run. The keys and looks mirror LOOK_KEY and LOOKS (src/lib/state/look.svelte.ts)
// and THEME_KEY (routes/+layout.svelte).
try {
  var look = localStorage.getItem('officina.look');
  document.documentElement.dataset.look =
    look === 'modernista' || look === 'tecnica' ? look : 'fucina';
  var theme = localStorage.getItem('officina.theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
} catch (error) {}
