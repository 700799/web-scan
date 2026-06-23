/* ===========================================================
 * SERPSCOPE — Slide-in drawer infrastructure (generic).
 *
 * Manages a single right-side drawer used by the Security Audit
 * (and any future "deep dive" panel). Handles:
 *
 *   • open / close transitions
 *   • body scroll lock while open
 *   • ESC and backdrop-click to close
 *   • basic focus trap (first focusable ↔ last focusable)
 *   • registered "kind" callbacks (kind → onOpen handler) so each
 *     consumer can lazy-populate the drawer body
 *
 * Markup contract (lives in index.html):
 *   <div id="drawer-backdrop" hidden></div>
 *   <aside id="drawer" hidden aria-hidden="true" tabindex="-1">
 *     <header class="drawer-head">
 *       <h2 id="drawer-title"></h2>
 *       <span id="drawer-meta" class="muted small"></span>
 *       <button id="drawer-close" aria-label="Close">×</button>
 *     </header>
 *     <div id="drawer-body" class="drawer-body"></div>
 *   </aside>
 * =========================================================== */

(function (global) {
  'use strict';
  const SS = global.SERPSCOPE || (global.SERPSCOPE = {});

  const handlers = {};   // kind → async (ctx, drawerEl) => void
  let openKind = null;
  let lastFocus = null;
  let keyHandler = null;
  let initialized = false;

  function $(id) { return document.getElementById(id); }

  function init() {
    if (initialized) return;
    initialized = true;
    const close = $('drawer-close');
    const backdrop = $('drawer-backdrop');
    close?.addEventListener('click', closeDrawer);
    backdrop?.addEventListener('click', closeDrawer);
  }

  function trapFocus(e) {
    if (e.key !== 'Tab') return;
    const drawer = $('drawer');
    if (!drawer) return;
    const focusables = drawer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
    else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
  }

  function onKey(e) {
    if (e.key === 'Escape') { closeDrawer(); return; }
    trapFocus(e);
  }

  async function openDrawer(kind, ctx = {}) {
    init();
    const drawer = $('drawer');
    const backdrop = $('drawer-backdrop');
    if (!drawer || !backdrop) return;
    openKind = kind;
    lastFocus = document.activeElement;

    drawer.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    backdrop.hidden = false;
    document.body.classList.add('drawer-open');
    // Force a reflow so the transition runs from the hidden state.
    void drawer.offsetWidth;
    drawer.classList.add('open');
    backdrop.classList.add('open');

    keyHandler = onKey;
    document.addEventListener('keydown', keyHandler);

    // Move focus into the drawer.
    const closeBtn = $('drawer-close');
    closeBtn?.focus();

    const handler = handlers[kind];
    if (handler) {
      try { await handler(ctx, drawer); }
      catch (e) { console.error('drawer handler failed', e); }
    }
  }

  function closeDrawer() {
    const drawer = $('drawer');
    const backdrop = $('drawer-backdrop');
    if (!drawer) return;
    drawer.classList.remove('open');
    backdrop?.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('drawer-open');
    if (keyHandler) { document.removeEventListener('keydown', keyHandler); keyHandler = null; }
    // Hide after the transition completes (matches the 250ms in CSS).
    setTimeout(() => {
      if (!drawer.classList.contains('open')) {
        drawer.hidden = true;
        if (backdrop) backdrop.hidden = true;
      }
    }, 260);
    openKind = null;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch {} }
    lastFocus = null;
  }

  function register(kind, handler) { handlers[kind] = handler; }

  function setHeader({ title, meta }) {
    const t = $('drawer-title');
    const m = $('drawer-meta');
    if (t && title != null) t.textContent = title;
    if (m) m.textContent = meta || '';
  }

  function getBody() { return $('drawer-body'); }
  function isOpen(kind) { return kind ? openKind === kind : openKind != null; }

  SS.drawer = { open: openDrawer, close: closeDrawer, register, setHeader, getBody, isOpen };
})(window);
