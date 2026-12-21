/* FIGHTBID 라이트/다크 테마 토글 (localStorage: ui_theme_mode) */
(function () {
  var KEY = 'ui_theme_mode';
  var root = document.documentElement;
  function sync() {
    var dark = root.getAttribute('data-theme') === 'dark';
    var btn = document.getElementById('themeToggle');
    if (btn) btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
  }
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#themeToggle') : null;
    if (!t) return;
    e.preventDefault();
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem(KEY, next); } catch (err) {}
    sync();
  });
  sync();
})();
