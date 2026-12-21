// Toolbar menus (owner request D-029): an icon opens its menu, the same icon closes it; opening one menu closes
// the other. Escape closes; a click on the map closes an open menu (unless a route is being drawn, where
// map clicks add points and the menu may stay open).

export function initMenus(ctx) {
  const { $, map } = ctx;
  const menus = { 'btn-style': 'menu-style', 'btn-library': 'library', 'btn-account': 'menu-account', 'new-route': 'menu-new' };   // D-092: the + menu   // D-090: points are a tab of the library   // + account (A2, D-089)   // + marked points (D-064)   // no layers menu (D-052); the route dock is opened by route.js

  // The library has two tabs (D-090): routes (#library) and personal points (#points-panel); one shows at a time.
  let libTab = 'routes';
  const libPanels = () => ({ routes: $('library'), points: $('points-panel') });
  const isOpen = (btnId) => (btnId === 'btn-library' ? Object.values(libPanels()).some((p) => p && !p.hidden) : !$(menus[btnId]).hidden);
  function setOpen(btnId, open) {
    $(btnId).setAttribute('aria-expanded', String(open));
    if (btnId === 'btn-library') {
      for (const [k, p] of Object.entries(libPanels())) if (p) p.hidden = !(open && k === libTab);
    } else $(menus[btnId]).hidden = !open;
  }
  function showLibTab(tab) {
    libTab = tab === 'points' ? 'points' : 'routes';
    for (const b of Object.keys(menus)) setOpen(b, b === 'btn-library');
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-lib-tab]');
    if (b) showLibTab(b.dataset.libTab);
  });
  function toggle(btnId) {
    const open = !isOpen(btnId);
    for (const b of Object.keys(menus)) setOpen(b, b === btnId ? open : false);
  }
  const closeAll = () => Object.keys(menus).forEach((b) => setOpen(b, false));

  for (const b of Object.keys(menus)) $(b).addEventListener('click', () => toggle(b));
  // Escape closes the menus, unless it is closing a dialog or a small menu on top of them (My Routes, D-056)
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) closeAll(); });
  map.on('click', () => { if (!ctx.isPlanning?.()) closeAll(); });

  return { open: (b) => { closeAll(); setOpen(b, true); }, closeAll, showLibTab, libTab: () => libTab };
}
