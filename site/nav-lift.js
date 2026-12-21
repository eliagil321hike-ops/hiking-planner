// D-091 (owner 2026-12-21): on the computer the small map buttons (compass, my location, 2D/3D) sit in the bottom
// right corner. Whatever panel is open at the bottom under them (route tools and data panel, day split, route view)
// pushes them up so they never overlap it: --nav-lift = the height the column must clear. The phone keeps its own
// rules (style.css, max-width 600px).

const PANELS = ['#route-dock', '#days-panel', '#days-profile', '#view-bar', '#view-profile'];
const GAP = 12;

export function initNavLift(ctx) {
  const desk = matchMedia('(min-width: 601px)');
  const col = () => document.querySelector('.maplibregl-ctrl-top-right');
  let raf = 0;
  function update() {
    raf = 0;
    const c = col();
    if (!c) return;
    let lift = 0;
    if (desk.matches) {
      // the column's horizontal band (it does not move sideways), with a little room
      const band = c.getBoundingClientRect();
      const x0 = band.left - 8, x1 = band.right + 8;
      const els = PANELS.flatMap((s) => [...document.querySelectorAll(`${s}, ${s} > *, ${s} > * > *`)]);
      for (const e of els) {
        if (e.closest('[hidden]') || !e.offsetParent && getComputedStyle(e).position !== 'fixed') continue;
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height || r.right < x0 || r.left > x1) continue;
        lift = Math.max(lift, innerHeight - r.top);
      }
    }
    document.documentElement.style.setProperty('--nav-lift', `${Math.round(lift ? lift + GAP : 0)}px`);
    ctx.results.navLift = Math.round(lift);
  }
  const later = () => { if (!raf) raf = requestAnimationFrame(update); };
  const ro = new ResizeObserver(later);
  const mo = new MutationObserver(later);
  for (const s of PANELS) {
    const e = document.querySelector(s);
    if (!e) continue;
    ro.observe(e);
    mo.observe(e, { attributes: true, attributeFilter: ['hidden', 'class', 'style'], subtree: true, childList: true });
  }
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  addEventListener('resize', later);
  desk.addEventListener('change', later);
  later();
  return { update };
}
