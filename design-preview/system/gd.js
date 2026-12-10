// G&D preview runtime: theme, bottom tabs, sheets, toggles. Preview only.
(() => {
  const root = document.documentElement;
  const q = new URLSearchParams(location.search);
  const setTheme = t => {
    root.classList.toggle('dark', t === 'dark');
    document.querySelectorAll('[data-theme-switch]').forEach(x => x.setAttribute('aria-checked', t === 'dark'));
  };
  setTheme(q.get('theme') || localStorage.getItem('gd-theme') || 'light');
  if (q.get('discipline')) root.dataset.discipline = q.get('discipline');
  addEventListener('message', e => {
    if (e.data && e.data.theme) setTheme(e.data.theme);
    if (e.data && e.data.discipline) root.dataset.discipline = e.data.discipline;
  });
  window.gdToggleTheme = () => {
    const t = root.classList.contains('dark') ? 'light' : 'dark';
    setTheme(t); localStorage.setItem('gd-theme', t);
  };

  document.addEventListener('DOMContentLoaded', () => {
    setTheme(root.classList.contains('dark') ? 'dark' : 'light');
    const tab = document.body.dataset.tab;
    if (tab) {
      const tabs = [
        ['chat', 'chat.html', 'chat_bubble', 'Chat'],
        ['library', 'library.html', 'folder_open', 'Library'],
        ['practice', 'practice-setup.html', 'quiz', 'Practice'],
        ['last-minute', 'last-minute.html', 'bolt', 'Last Minute'],
        ['more', 'more.html', 'apps', 'More'],
      ];
      const nav = document.createElement('nav');
      nav.className = 'tabs'; nav.setAttribute('aria-label', 'Main navigation');
      nav.innerHTML = tabs.map(([id, href, icon, label]) =>
        `<a href="${href}${location.search}" ${id === tab ? 'aria-current="page"' : ''}><span class="ms">${icon}</span>${label}</a>`).join('');
      document.body.appendChild(nav);
    }

    // Sheets: [data-sheet="id"] opens #id; [data-close] or scrim closes
    let scrim = document.querySelector('.scrim');
    if (document.querySelector('.sheet') && !scrim) {
      scrim = document.createElement('div'); scrim.className = 'scrim'; document.body.appendChild(scrim);
    }
    const close = () => {
      document.body.classList.remove('sheet-open');
      document.querySelectorAll('.sheet.is-open').forEach(s => s.classList.remove('is-open'));
    };
    document.addEventListener('click', e => {
      const opener = e.target.closest('[data-sheet]');
      if (opener) {
        const s = document.getElementById(opener.dataset.sheet);
        if (s) {
          if (opener.dataset.fill) {
            const f = JSON.parse(opener.dataset.fill);
            Object.entries(f).forEach(([sel, html]) => { const el = s.querySelector(sel); if (el) el.innerHTML = html; });
          }
          s.classList.add('is-open'); document.body.classList.add('sheet-open');
          const c = s.querySelector('[data-close]'); c && c.focus({ preventScroll: true });
        }
        return;
      }
      if (e.target.closest('[data-close]') || e.target === scrim) close();

      // Single-choice groups
      const g = e.target.closest('.seg button, [data-choice] > button, [data-choice] > .chip');
      if (g) g.parentElement.querySelectorAll(':scope > button, :scope > .chip').forEach(b => b.setAttribute('aria-pressed', b === g));
      const multi = e.target.closest('[data-multi] > .chip');
      if (multi) multi.setAttribute('aria-pressed', multi.getAttribute('aria-pressed') !== 'true');
      const t = e.target.closest('.toggle:not([data-theme-switch])');
      if (t) t.setAttribute('aria-checked', t.getAttribute('aria-checked') !== 'true');
    });
    addEventListener('keydown', e => e.key === 'Escape' && close());
  });
})();
