import { $, qsa } from './util.js';
import { icon } from './icons.js';

export function setupSidebar() {
  const root = document.documentElement;
  const sidebar = $('sidebar'), menu = $('menu'), close = $('close-menu'), scrim = $('scrim');
  const frame = $('frame'), skip = document.querySelector('.skip'), tabbar = $('tabbar');
  const brand = sidebar.querySelector('.brand'), tooltip = $('sidebar-tooltip');
  const narrow = matchMedia('(max-width:900px)');
  const collapsed = () => root.dataset.sidebar === 'collapsed';
  const drawerOpen = () => sidebar.classList.contains('open');
  let opener = menu, peekTimer, tooltipTimer;

  close.innerHTML = icon('close');
  $('signout').insertAdjacentHTML('afterbegin', icon('signout'));

  function hideTooltip() {
    clearTimeout(tooltipTimer);
    tooltip.hidden = true;
  }

  function showTooltip(target) {
    if (!target || narrow.matches || !collapsed() || sidebar.hasAttribute('data-peek')) return;
    clearTimeout(tooltipTimer);
    tooltip.textContent = target.dataset.tooltip;
    tooltip.hidden = false;
    const rect = target.getBoundingClientRect();
    tooltip.style.top = `${rect.top + rect.height / 2}px`;
  }

  function endPeek() {
    clearTimeout(peekTimer);
    sidebar.removeAttribute('data-peek');
  }

  function syncToggle() {
    const expanded = narrow.matches ? drawerOpen() : !collapsed();
    const label = narrow.matches ? (expanded ? 'Close navigation' : 'Open navigation')
      : (expanded ? 'Collapse sidebar' : 'Expand sidebar');
    menu.setAttribute('aria-expanded', String(expanded));
    menu.setAttribute('aria-label', label);
    menu.title = `${label} (Alt+Shift+M)`;
    tabbar.querySelector('[data-more]')?.setAttribute('aria-expanded', String(drawerOpen()));
  }

  function setDrawer(open) {
    const wasOpen = drawerOpen();
    const panelHadFocus = sidebar.contains(document.activeElement);
    sidebar.classList.toggle('open', open);
    sidebar.inert = narrow.matches && !open;
    frame.inert = skip.inert = open;
    scrim.hidden = !open;
    if (open) {
      sidebar.setAttribute('role', 'dialog');
      sidebar.setAttribute('aria-modal', 'true');
      close.focus({ preventScroll: true });
    } else {
      sidebar.removeAttribute('role');
      sidebar.removeAttribute('aria-modal');
      if (wasOpen || (narrow.matches && panelHadFocus)) {
        const more = narrow.matches && opener !== menu && !tabbar.hidden && tabbar.querySelector('[data-more]');
        (more || menu).focus({ preventScroll: true });
      }
    }
    syncToggle();
  }

  function closeMenu() {
    endPeek();
    hideTooltip();
    if (drawerOpen()) setDrawer(false);
  }

  function syncLayout() {
    endPeek();
    hideTooltip();
    menu.innerHTML = icon(narrow.matches ? 'menu' : 'sidebar');
    setDrawer(false);
  }

  function toggle() {
    if (narrow.matches) {
      setDrawer(!drawerOpen());
      return;
    }
    const next = !collapsed();
    if (next) root.dataset.sidebar = 'collapsed';
    else delete root.dataset.sidebar;
    try { localStorage.setItem('tower-sidebar', next ? 'collapsed' : 'expanded'); } catch {}
    endPeek();
    hideTooltip();
    syncToggle();
    if (next) showTooltip(document.activeElement?.closest('[data-tooltip]'));
  }

  menu.onclick = () => { opener = menu; toggle(); };
  close.onclick = scrim.onclick = closeMenu;
  tabbar.addEventListener('click', event => {
    const more = event.target.closest('[data-more]');
    if (more && narrow.matches) { opener = more; setDrawer(true); }
  });
  sidebar.addEventListener('click', event => {
    if (event.target.closest('a[href]') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) closeMenu();
  });
  narrow.addEventListener('change', syncLayout);
  syncLayout();

  // The brand area reveals labels. Navigation icons keep their own hover and focus tooltips.
  brand.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse' || narrow.matches || !collapsed()) return;
    peekTimer = setTimeout(() => {
      hideTooltip();
      sidebar.setAttribute('data-peek', '');
    }, 240);
  });
  brand.addEventListener('pointerleave', () => clearTimeout(peekTimer));
  sidebar.addEventListener('pointerleave', endPeek);
  sidebar.addEventListener('pointerover', event => {
    const target = event.target.closest('[data-tooltip]');
    if (event.pointerType === 'mouse' && target !== brand) showTooltip(target);
  });
  sidebar.addEventListener('pointerout', event => {
    const target = event.target.closest('[data-tooltip]');
    if (target && !target.contains(event.relatedTarget) && !tooltip.hidden) {
      clearTimeout(tooltipTimer);
      tooltipTimer = setTimeout(hideTooltip, 160);
    }
  });
  tooltip.addEventListener('pointerenter', () => clearTimeout(tooltipTimer));
  tooltip.addEventListener('pointerleave', hideTooltip);
  sidebar.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) showTooltip(event.target.closest('[data-tooltip]'));
  });
  sidebar.addEventListener('focusout', hideTooltip);
  $('nav').addEventListener('scroll', hideTooltip);

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape' && (drawerOpen() || sidebar.hasAttribute('data-peek') || !tooltip.hidden)) {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (event.key === 'Tab' && drawerOpen()) {
      const controls = qsa('a[href], button:not([hidden])', sidebar);
      const start = event.shiftKey ? controls[0] : controls.at(-1);
      if (document.activeElement === start) {
        event.preventDefault();
        (event.shiftKey ? controls.at(-1) : controls[0]).focus();
      }
    }
    if (event.code === 'KeyM' && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
        !event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
      event.preventDefault();
      if (!event.repeat) {
        opener = document.activeElement?.closest('[data-more]') || menu;
        toggle();
      }
    }
  });

  return { closeMenu, hideTooltip };
}
