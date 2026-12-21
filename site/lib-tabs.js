// The library's two tabs (D-090, owner 2026-12-21): "מסלולים" (library.js) and "נקודות" (markers.js).
// Both windows draw the same tab row in their header; menus.js switches between them (data-lib-tab).

export function libTabs(t, active, nRoutes, nPoints) {
  const tab = (k, label, n) => `<button type="button" role="tab" class="lib-tab" data-lib-tab="${k}" aria-selected="${active === k}">${label}${n == null ? '' : ` <span>${n}</span>`}</button>`;
  return `<div class="lib-tabs" role="tablist" aria-label="${t('lib.tabs')}">${tab('routes', t('lib.tabRoutes'), nRoutes)}${tab('points', t('lib.tabPoints'), nPoints)}</div>`;
}
