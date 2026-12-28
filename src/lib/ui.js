/* Petits utilitaires DOM, icônes, toasts et modales (aucune dépendance). */

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
  'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  'file-text': '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  printer: '<path d="M6 9V3h12v6M6 18H4v-6h16v6h-2M7 14h10v7H7z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  table: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M3 15h18M9 5v14M15 5v14"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5-8 8"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>',
  'align-left': '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  'align-center': '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  'align-right': '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  'align-justify': '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
  'list-bullet': '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  sparkles: '<path d="M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  'chevron-down': '<path d="M6 9l6 6 6-6"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  alert: '<path d="M12 4l9 16H3zM12 10v4M12 17v.5"/>',
  'wifi-off': '<path d="M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 4-2.3M19 13a10 10 0 0 0-5.5-2.7M12 20h.01M2 8.5a15 15 0 0 1 4.2-2.7M22 8.5a15 15 0 0 0-11.5-3.6"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 4v5h5M4 13a8 8 0 0 0 14.9 3M20 20v-5h-5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19a2 2 0 0 0 2 2h13"/>',
  logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  'page-break': '<path d="M4 4h16v6H4zM4 14h16v6H4zM8 10l-2 2 2 2M16 10l2 2-2 2"/>',
  'list-ordered': '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 5h1v4M3.5 13.5c0-.8.6-1.5 1.4-1.5s1.4.6 1.4 1.4c0 1.6-2.8 1.9-2.8 3.6h3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  save: '<path d="M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7"/>'
};

export function icon(name, cls = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Crée un élément DOM : el('div', { class: 'x', text: '…', onclick }, …enfants). */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') node.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly' || key === 'required') node[key] = Boolean(value);
    else if (key === 'for') node.htmlFor = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function brandMarkup() {
  return `<span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 28 28" width="28" height="28"><rect width="28" height="28" rx="8" fill="var(--teal)"/><path d="M9.2 7.5h10v3.1h-6.5v2.6h5.6v3h-5.6v3.2h6.7v3.1H9.2z" fill="#fff9f3"/><circle cx="21.2" cy="7.6" r="2.2" fill="#efbfa0"/></svg></span><span class="brand-name">elen</span><span class="brand-app">Docs</span>`;
}

export function brandLink(href = '#/', attrs = {}) {
  return el('a', { class: 'brand', href, 'aria-label': 'Elen Docs — accueil', ...attrs, html: brandMarkup() });
}

export function toast(message, type = 'info', ms = 3600) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const node = el('div', { class: `toast${type === 'error' ? ' is-error' : ''}`, role: type === 'error' ? 'alert' : 'status', text: message });
  root.appendChild(node);
  setTimeout(() => { node.style.opacity = '0'; node.style.transition = 'opacity .2s'; setTimeout(() => node.remove(), 220); }, ms);
}

/* ------------------------------- Popovers -------------------------------- */
let activePopover = null;

export function closePopover() {
  if (!activePopover) return;
  const { node, anchor, onClose, cleanup } = activePopover;
  activePopover = null;
  node.remove();
  if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'false');
  if (cleanup) cleanup();
  if (onClose) onClose();
}

/**
 * Ouvre un panneau flottant ancré sous un bouton (jamais rogné par les barres défilantes).
 * `content` peut être un Node ou une chaîne HTML statique (construite par l'application, jamais par l'utilisateur).
 */
export function openPopover(anchor, content, { align = 'left', onClose, label = '' } = {}) {
  if (activePopover && activePopover.anchor === anchor) {
    closePopover();
    return null;
  }
  closePopover();
  const node = el('div', { class: 'menu-popover is-floating', role: 'menu', 'aria-label': label || undefined });
  appendChildren(node, [content]);
  document.body.appendChild(node);
  const rect = anchor.getBoundingClientRect();
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  let left = align === 'right' ? rect.right - width : rect.left;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  node.style.left = `${Math.round(left)}px`;
  node.style.top = `${Math.round(top)}px`;
  anchor.setAttribute('aria-expanded', 'true');

  const onPointerDown = (event) => {
    if (node.contains(event.target) || anchor.contains(event.target)) return;
    closePopover();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closePopover(); anchor.focus(); }
  };
  const onScroll = (event) => {
    if (node.contains(event.target)) return;
    if (event.target === document || !node.contains(event.target)) closePopover();
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', onPointerDown, true);
  }, 0);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', closePopover);
  window.addEventListener('scroll', onScroll, true);
  activePopover = {
    node, anchor, onClose,
    cleanup: () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', closePopover);
      window.removeEventListener('scroll', onScroll, true);
    }
  };
  return { node, close: closePopover };
}

/** Crée un élément de menu : menuItem(iconName, label, onClick, hint?). */
export function menuItem(iconName, label, onClick, hint = '', extra = {}) {
  return el('button', {
    class: 'menu-item', type: 'button', role: 'menuitem', disabled: Boolean(extra.disabled), ...extra,
    onclick: (event) => { closePopover(); onClick(event); }
  }, iconName ? el('span', { html: icon(iconName), style: 'display:inline-flex' }) : null, el('span', { text: label, style: 'flex:1' }), hint ? el('span', { class: 'menu-item-hint', text: hint }) : null);
}

/* ------------------------------- Modales --------------------------------- */
let activeModal = null;

export function closeModal() {
  if (!activeModal) return;
  const { backdrop, onClose, previousFocus } = activeModal;
  activeModal = null;
  document.removeEventListener('keydown', onKeydown, true);
  backdrop.remove();
  if (onClose) onClose();
  if (previousFocus && typeof previousFocus.focus === 'function') {
    try { previousFocus.focus(); } catch { /* élément disparu */ }
  }
}

function onKeydown(event) {
  if (!activeModal) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (activeModal.dismissible) closeModal();
    return;
  }
  if (event.key === 'Tab') {
    const focusables = [...activeModal.dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((node) => !node.disabled && node.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
}

/**
 * openModal({ title, body (Node|string), footer (Node|array), size, dismissible, onClose })
 * Retourne { close, dialog, bodyEl }.
 */
export function openModal({ title, body, footer, size = '', dismissible = true, onClose, labelledBy } = {}) {
  closeModal();
  const root = document.getElementById('modal-root');
  const titleId = `modal-title-${Math.random().toString(36).slice(2, 8)}`;
  const previousFocus = document.activeElement;
  const bodyEl = el('div', { class: 'modal-body' });
  appendChildren(bodyEl, [body]);
  const closeBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fermer', html: icon('x'), onclick: () => closeModal() });
  const dialog = el('div', { class: `modal ${size}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': title ? titleId : (labelledBy || undefined), tabindex: '-1' },
    title ? el('div', { class: 'modal-head' }, el('h2', { id: titleId, text: title }), closeBtn) : null,
    bodyEl,
    footer ? el('div', { class: 'modal-foot' }, footer) : null
  );
  const backdrop = el('div', { class: 'modal-backdrop', onmousedown: (event) => { if (event.target === backdrop && dismissible) closeModal(); } }, dialog);
  root.appendChild(backdrop);
  activeModal = { backdrop, dialog, bodyEl, onClose, dismissible, previousFocus };
  document.addEventListener('keydown', onKeydown, true);
  const focusTarget = dialog.querySelector('[data-autofocus]') || dialog.querySelector('input:not([type="hidden"]), select, textarea, button') || dialog;
  setTimeout(() => { try { focusTarget.focus(); } catch { /* ignore */ } }, 0);
  return { close: closeModal, dialog, bodyEl };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirmer', cancelLabel = 'Annuler', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const cancel = el('button', { class: 'btn', type: 'button', text: cancelLabel, onclick: () => { finish(false); closeModal(); } });
    const ok = el('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', text: confirmLabel, 'data-autofocus': '', onclick: () => { finish(true); closeModal(); } });
    openModal({
      title,
      body: el('p', { class: 'modal-wide-copy', text: message, style: 'margin:0' }),
      footer: [cancel, ok],
      onClose: () => finish(false)
    });
  });
}

/* ------------------------------ Formatage -------------------------------- */
export function formatDate(iso, withTime = true) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  const options = sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' };
  let text = date.toLocaleDateString('fr-FR', options);
  if (sameDay && withTime) text = `Aujourd’hui, ${text}`;
  else if (withTime && !sameDay) text = `${text}, ${date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  return text;
}

export function formatNumber(n) {
  return Number(n || 0).toLocaleString('fr-FR');
}

export function createIconsRefresh(root = document) {
  // Les icônes sont injectées via `html: icon(...)` : rien à rafraîchir.
  return root;
}
