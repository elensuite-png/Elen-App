/* ==========================================================================
   ELEN DOCS — Application (navigation, comptes, documents, synchronisation)
   --------------------------------------------------------------------------
   Parcours : chargement → connexion / inscription → liste des documents → éditeur.
   Persistance : IndexedDB (cache local + file d'attente hors ligne) puis serveur
   (autosave). Un conflit n'écrase jamais silencieusement : l'utilisateur choisit.
   ========================================================================== */
import './styles.css';
import { api, ApiError } from './lib/api.js';
import { localDb } from './lib/db.js';
import { isDesktop } from './lib/desktop.js';
import {
  session, initSession, establishSession, enterGuestSession, clearStoredSession, forgetProfile, pruneOtherUsers, initialsOf
} from './lib/session.js';
import { createEditorView, DEFAULT_SETTINGS, normalizeSettingsClient } from './editor/editor.js';
import { importDocxBytes, importTxtBytes, pickFile } from './lib/exim.js';
import {
  el, icon, clear, brandMarkup, toast, openModal, confirmDialog, closeModal, closePopover, formatDate, formatNumber
} from './lib/ui.js';

const appRoot = document.getElementById('app');
const APP_NAME = 'Elen Docs';
const AUTOSAVE_LOCAL_MS = 280;
const AUTOSAVE_SERVER_MS = 1400;

const state = {
  view: 'loading',
  user: null,
  offline: false,
  docs: new Map(),
  currentId: null,
  editorApi: null,
  docsUi: null,
  syncing: new Map(),
  syncQueued: new Set(),
  persistTimers: new Map(),
  syncTimers: new Map(),
  refreshToken: 0,
  conflictModalFor: null,
  theme: 'light',
  unauthorizedHandled: false
};

/* ================================ Utilitaires ============================= */
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
}));
const nowIso = () => new Date().toISOString();
const emptyDoc = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });
const plainDoc = (doc) => JSON.parse(JSON.stringify(doc));

function plainTextOf(content, paragraphBreak = '\n') {
  const parts = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'text' && typeof node.text === 'string') { parts.push(node.text); return; }
    if (node.type === 'hardBreak') { parts.push(paragraphBreak); return; }
    const block = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock', 'tableRow', 'tableCell', 'tableHeader'].includes(node.type);
    if (block) parts.push(paragraphBreak);
    if (Array.isArray(node.content)) node.content.forEach(walk);
    if (block) parts.push(paragraphBreak);
  };
  walk(content);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function statsOfContent(content) {
  const text = plainTextOf(content, ' ');
  const matches = text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  const flat = text.replace(/\s+/g, ' ').trim();
  return { words: matches ? matches.length : 0, excerpt: flat.length > 150 ? `${flat.slice(0, 149).trimEnd()}…` : flat };
}

function excerptForCompare(content, max = 700) {
  const text = plainTextOf(content, '\n').replace(/\n{2,}/g, '\n').trim();
  if (!text) return '(document vide)';
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

function makeLocalDoc({ id = uuid(), title = 'Document sans titre', content = emptyDoc(), settings = DEFAULT_SETTINGS } = {}) {
  const stats = statsOfContent(content);
  const now = nowIso();
  return {
    id,
    userId: state.user.id,
    title: String(title || 'Document sans titre').slice(0, 160),
    content,
    settings: normalizeSettingsClient(settings),
    version: 0,
    createdAt: now,
    updatedAt: now,
    dirty: true,
    localRev: 1,
    conflict: null,
    excerpt: stats.excerpt,
    wordCount: stats.words,
    syncedAt: null,
    lastError: null
  };
}

function normalizeLocalRecord(rec) {
  const settings = normalizeSettingsClient(rec.settings);
  const stats = statsOfContent(rec.content);
  return {
    ...rec,
    settings,
    version: Number(rec.version) || 0,
    dirty: Boolean(rec.dirty),
    localRev: Number(rec.localRev) || 0,
    conflict: rec.conflict || null,
    excerpt: typeof rec.excerpt === 'string' && !rec.dirty ? rec.excerpt : stats.excerpt,
    wordCount: typeof rec.wordCount === 'number' && !rec.dirty ? rec.wordCount : stats.words,
    lastError: rec.lastError || null
  };
}

function syncStateOf(doc) {
  if (doc.conflict) return 'conflict';
  if (state.syncing.has(doc.id)) return 'saving';
  if (!doc.dirty && doc.version > 0) return 'saved';
  if (!navigator.onLine) return doc.version === 0 ? 'local' : 'offline';
  if (doc.dirty && doc.lastError) return 'error';
  if (doc.dirty) return doc.version === 0 ? 'local' : 'dirty';
  return 'saved';
}

/* ================================= Thème ================================== */
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('elen-theme'); } catch { /* stockage indisponible */ }
  const prefersDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved === 'dark' || saved === 'light' ? saved : (prefersDark ? 'dark' : 'light');
  applyTheme(theme);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#121918' : '#faf6f0');
  for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
    btn.innerHTML = `${icon(theme === 'dark' ? 'sun' : 'moon')}<span class="hide-sm">${theme === 'dark' ? 'Clair' : 'Sombre'}</span>`;
    btn.setAttribute('aria-label', theme === 'dark' ? 'Passer au thème clair' : 'Passer au thème sombre');
    btn.title = theme === 'dark' ? 'Thème clair' : 'Thème sombre';
  }
  if (state.editorApi) state.editorApi.setThemeIcon(theme === 'dark');
}

function toggleTheme() {
  const next = state.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('elen-theme', next); } catch { /* ignore */ }
  applyTheme(next);
}

function brandEl() {
  return el('div', { class: 'brand', html: brandMarkup() });
}

function themeButton(extraClass = '') {
  return el('button', { class: `${extraClass} btn btn-sm`, type: 'button', 'data-theme-toggle': '', title: 'Changer de thème', onclick: () => toggleTheme() });
}

/* ============================== Vue chargement ============================ */
function renderLoading() {
  state.view = 'loading';
  clear(appRoot);
  appRoot.appendChild(el('div', { class: 'view', style: 'align-items:center;justify-content:center;gap:14px;color:var(--muted)' },
    brandEl(),
    el('p', { text: 'Chargement de vos documents…', style: 'margin:0' })
  ));
}

/* ================================== Auth ================================== */
function renderAuth({ notice = '', offline = false } = {}) {
  closeModal(); closePopover();
  state.view = 'auth';
  state.user = null;
  state.editorApi = null;
  state.currentId = null;
  state.docsUi = null;
  clear(appRoot);

  let mode = 'login';
  const card = el('div', { class: 'auth-card' });
  const tabs = el('div', { class: 'auth-tabs', role: 'tablist', 'aria-label': 'Connexion ou création de compte' });
  const tabLogin = el('button', { class: 'auth-tab', type: 'button', role: 'tab', id: 'tab-login', 'aria-selected': 'true', 'aria-controls': 'auth-form', text: 'Se connecter' });
  const tabRegister = el('button', { class: 'auth-tab', type: 'button', role: 'tab', id: 'tab-register', 'aria-selected': 'false', 'aria-controls': 'auth-form', text: 'Créer un compte' });
  tabs.append(tabLogin, tabRegister);

  const noticeEl = notice ? el('p', { class: `${offline ? 'form-note' : 'form-note'}`, role: 'status', text: notice, style: 'margin-bottom:14px' }) : null;

  const nameField = el('div', { class: 'field', hidden: true },
    el('label', { for: 'auth-name', text: 'Nom complet' }),
    el('input', { class: 'input', id: 'auth-name', type: 'text', autocomplete: 'name', maxlength: '80', placeholder: 'Camille Laurent' }),
    el('p', { class: 'field-error', id: 'err-name', hidden: true })
  );
  const emailField = el('div', { class: 'field' },
    el('label', { for: 'auth-email', text: 'Adresse e-mail' }),
    el('input', { class: 'input', id: 'auth-email', type: 'email', autocomplete: 'email', maxlength: '254', placeholder: 'vous@exemple.fr', required: true, 'data-autofocus': '' }),
    el('p', { class: 'field-error', id: 'err-email', hidden: true })
  );
  const passwordField = el('div', { class: 'field' },
    el('label', { for: 'auth-password', text: 'Mot de passe' }),
    el('input', { class: 'input', id: 'auth-password', type: 'password', autocomplete: 'current-password', maxlength: '200', placeholder: '••••••••', required: true }),
    el('p', { class: 'field-hint', id: 'auth-pass-hint', text: '8 caractères minimum.', hidden: true }),
    el('p', { class: 'field-error', id: 'err-password', hidden: true })
  );
  const formError = el('p', { class: 'form-error', id: 'auth-error', role: 'alert', hidden: true });
  const submit = el('button', { class: 'btn btn-primary btn-block', id: 'auth-submit', type: 'submit', text: 'Se connecter' });
  const guestButton = el('button', { class: 'btn btn-block', id: 'auth-guest', type: 'button', text: 'Continuer sans compte' });
  guestButton.addEventListener('click', async () => {
    guestButton.disabled = true;
    guestButton.textContent = 'Ouverture de votre espace…';
    try {
      const user = await enterGuestSession();
      state.user = user;
      state.offline = true;
      state.unauthorizedHandled = false;
      await loadLocalDocs();
      renderDocs();
      toast('Espace invité activé. Vos documents resteront sur cet appareil.', 'info', 4200);
    } catch (error) {
      guestButton.disabled = false;
      guestButton.textContent = 'Continuer sans compte';
      formError.textContent = error?.message || 'Impossible d’ouvrir le mode invité.';
      formError.hidden = false;
    }
  });
  const form = el('form', { id: 'auth-form', role: 'tabpanel', novalidate: '' }, noticeEl, nameField, emailField, passwordField, formError, submit, guestButton);

  const nameInput = nameField.querySelector('input');
  const emailInput = emailField.querySelector('input');
  const passwordInput = passwordField.querySelector('input');
  const errors = { name: { field: nameField, el: nameField.querySelector('.field-error') }, email: { field: emailField, el: emailField.querySelector('.field-error') }, password: { field: passwordField, el: passwordField.querySelector('.field-error') } };

  function setFieldError(key, message) {
    const target = errors[key];
    const input = target.field.querySelector('input');
    target.el.textContent = message || '';
    target.el.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  function clearErrors() {
    for (const key of Object.keys(errors)) setFieldError(key, '');
    formError.hidden = true;
    formError.textContent = '';
  }
  function setMode(next) {
    mode = next;
    const isRegister = mode === 'register';
    tabLogin.setAttribute('aria-selected', isRegister ? 'false' : 'true');
    tabRegister.setAttribute('aria-selected', isRegister ? 'true' : 'false');
    nameField.hidden = !isRegister;
    nameInput.required = isRegister;
    document.getElementById('auth-pass-hint').hidden = !isRegister;
    passwordInput.setAttribute('autocomplete', isRegister ? 'new-password' : 'current-password');
    submit.textContent = isRegister ? 'Créer mon compte' : 'Se connecter';
    clearErrors();
    (isRegister ? nameInput : emailInput).focus();
  }
  tabLogin.addEventListener('click', () => setMode('login'));
  tabRegister.addEventListener('click', () => setMode('register'));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors();
    const isRegister = mode === 'register';
    const name = nameInput.value.replace(/\s+/g, ' ').trim();
    const email = emailInput.value.trim().toLowerCase();
    const password = passwordInput.value;
    let valid = true;
    if (isRegister && (name.length < 2 || name.length > 80)) { setFieldError('name', 'Indiquez un nom entre 2 et 80 caractères.'); valid = false; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { setFieldError('email', 'Saisissez une adresse e-mail valide.'); valid = false; }
    if (!isRegister && !password) { setFieldError('password', 'Saisissez votre mot de passe.'); valid = false; }
    if (isRegister && (password.length < 8 || password.length > 200)) { setFieldError('password', 'Le mot de passe doit contenir au moins 8 caractères.'); valid = false; }
    if (!valid) { (form.querySelector('[aria-invalid="true"]') || emailInput).focus(); return; }

    submit.disabled = true;
    submit.textContent = isRegister ? 'Création du compte…' : 'Connexion…';
    try {
      const data = isRegister ? await api.register(name, email, password) : await api.login(email, password);
      await establishSession(data);
      state.user = session.user;
      state.offline = false;
      state.unauthorizedHandled = false;
      toast(`Bienvenue, ${String(state.user.name || '').split(/\s+/)[0] || ''} !`);
      renderDocs();
      await refreshDocs();
    } catch (error) {
      submit.disabled = false;
      submit.textContent = isRegister ? 'Créer mon compte' : 'Se connecter';
      if (error instanceof ApiError && error.errors) {
        for (const key of ['name', 'email', 'password']) if (error.errors[key]) setFieldError(key, error.errors[key]);
      }
      formError.textContent = error?.isNetwork
        ? 'Serveur injoignable. Vérifiez votre connexion puis réessayez.'
        : (error?.message || 'Connexion impossible. Réessayez.');
      formError.hidden = false;
    }
  });

  card.append(
    el('div', { class: 'auth-head' }, brandEl(),
      el('div', {}, el('h1', { text: 'Écrire simplement, partout.', style: 'margin:0 0 6px;font-size:24px;letter-spacing:-0.02em;line-height:1.2' }),
        el('p', { text: 'Retrouvez vos documents, leur mise en page A4 et leur historique. Vos textes restent privés.' }))
    ),
    tabs, form
  );
  const wrap = el('div', { class: 'auth-wrap' }, card,
    el('p', { class: 'auth-tagline', text: 'Elen Docs — rédaction, mise en page et export DOCX, PDF, TXT.' })
  );
  const view = el('div', { class: 'view auth-view' }, wrap);
  appRoot.appendChild(view);
  document.body.dataset.view = 'auth';
  setMode('login');
}

/* =============================== Liste des documents ====================== */
function renderDocs() {
  closeModal(); closePopover();
  state.view = 'docs';
  state.editorApi = null;
  state.currentId = null;
  clear(appRoot);
  document.body.dataset.view = 'docs';

  const firstName = String(state.user?.name || '').trim().split(/\s+/)[0] || '';
  const banner = el('div', { class: 'connection-banner', id: 'conn-banner', role: 'status', hidden: true },
    el('span', { html: icon('wifi-off'), style: 'display:inline-flex' }),
    el('span', { id: 'conn-banner-text' })
  );
  const greeting = el('h1', { id: 'docs-greeting' });
  const subtitle = el('p', { id: 'docs-subtitle' });
  const searchInput = el('input', { class: 'input', id: 'docs-search', type: 'search', placeholder: 'Rechercher un document…', 'aria-label': 'Rechercher un document' });
  const searchWrap = el('div', { class: 'docs-search' });
  searchWrap.innerHTML = icon('search');
  searchWrap.appendChild(searchInput);
  const syncAllBtn = el('button', { class: 'btn btn-sm btn-soft', type: 'button', id: 'docs-sync-all', hidden: true, onclick: () => { syncAllPending(); } });
  const countEl = el('span', { class: 'docs-count', id: 'docs-count', role: 'status' });
  const grid = el('div', { class: 'doc-grid', id: 'doc-grid' });

  const newBtn = el('button', { class: 'btn btn-primary', type: 'button', id: 'docs-new', html: `${icon('plus')}<span>Nouveau document</span>`, onclick: () => createNewDocument() });
  const importBtn = el('button', { class: 'btn', type: 'button', id: 'docs-import', html: `${icon('upload')}<span>Importer</span>`, onclick: () => importFlow() });
  const logoutBtn = el('button', { class: 'icon-btn', type: 'button', id: 'docs-logout', title: state.user?.guest ? 'Quitter le mode invité' : 'Se déconnecter', 'aria-label': state.user?.guest ? 'Quitter le mode invité' : 'Se déconnecter', html: icon('logout'), onclick: () => logoutFlow() });
  const userChip = el('span', { class: 'user-chip', title: state.user?.guest ? 'Espace local sans compte' : (state.user?.email || state.user?.name || '') },
    el('span', { class: 'user-avatar', text: initialsOf(state.user?.name) }),
    el('span', { class: 'user-name', text: state.user?.name || '' })
  );

  const topbar = el('header', { class: 'topbar' },
    brandEl(), el('span', { class: 'spacer' }), themeButton('btn-ghost'), userChip, logoutBtn
  );
  const main = el('main', { class: 'docs-main' },
    el('div', { class: 'docs-hero' },
      el('div', {}, greeting, subtitle),
      el('div', { class: 'docs-hero-actions' }, importBtn, newBtn)
    ),
    el('div', { class: 'docs-tools' }, searchWrap, syncAllBtn, countEl),
    grid,
    el('div', { class: 'docs-footnote' },
      el('p', { text: state.user?.guest ? 'Mode invité : vos documents sont conservés localement sur cet appareil. Ils ne sont pas envoyés au serveur.' : 'Vos documents sont privés : chaque compte n’accède qu’à ses propres documents, et cette autorisation est contrôlée par le serveur.' }),
      el('p', { text: state.user?.guest ? 'Les documents du mode invité restent sur cet appareil. Pour les retrouver sur plusieurs appareils, créez un compte et connectez-vous.' : 'Chaque modification est d’abord enregistrée sur cet appareil, puis synchronisée automatiquement. Hors ligne, vous continuez à écrire : l’envoi reprend au retour de la connexion.' })
    )
  );
  const view = el('div', { class: 'view docs-view' }, topbar, banner, main);
  appRoot.appendChild(view);
  state.docsUi = { view, banner, bannerText: banner.querySelector('#conn-banner-text'), greeting, subtitle, searchInput, syncAllBtn, countEl, grid, userChip, logoutBtn, firstName };
  applyTheme(state.theme);
  searchInput.addEventListener('input', () => renderDocsList());
  updateDocsChrome();
  renderDocsList();
}

function updateDocsChrome() {
  const ui = state.docsUi;
  if (!ui) return;
  const offline = !navigator.onLine || state.offline;
  ui.banner.hidden = !offline;
  ui.bannerText.textContent = state.user?.guest
    ? 'Mode invité : aucun compte requis. Vos documents sont enregistrés uniquement sur cet appareil et ne sont pas synchronisés.'
    : offline
      ? (navigator.onLine ? 'Serveur injoignable pour le moment — vos documents restent disponibles sur cet appareil.' : 'Vous êtes hors ligne — vos documents restent disponibles sur cet appareil. Les modifications seront synchronisées au retour de la connexion.')
      : '';
  ui.greeting.textContent = ui.firstName ? `Bonjour ${ui.firstName}` : 'Vos documents';
  ui.subtitle.textContent = state.user?.guest
    ? 'Espace invité : rédigez, mettez en page et exportez sans créer de compte. Vos documents restent sur cet appareil.'
    : offline
      ? 'Mode hors ligne : consultez et modifiez vos documents, tout sera synchronisé dès que possible.'
      : 'Rédigez, mettez en page et exportez. Tout est enregistré sur cet appareil puis synchronisé avec votre compte.';
  if (ui.userChip) ui.userChip.title = state.user?.email || state.user?.name || '';
}

function pendingDocsForUser() {
  if (!state.user) return [];
  return [...state.docs.values()].filter((doc) => doc.userId === state.user.id && (doc.dirty || doc.version === 0));
}

function renderDocsList() {
  const ui = state.docsUi;
  if (!ui || !state.user) return;
  updateDocsChrome();
  const query = ui.searchInput.value.trim().toLowerCase();
  const all = [...state.docs.values()].filter((doc) => doc.userId === state.user.id)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const visible = query
    ? all.filter((doc) => `${doc.title || ''}\n${doc.excerpt || ''}`.toLowerCase().includes(query))
    : all;
  const pending = pendingDocsForUser();
  ui.syncAllBtn.hidden = state.user?.guest || pending.length === 0;
  ui.syncAllBtn.disabled = !navigator.onLine || Boolean(state.user?.guest);
  ui.syncAllBtn.innerHTML = `${icon('refresh')}<span>Synchroniser (${pending.length})</span>`;
  ui.syncAllBtn.title = navigator.onLine ? 'Envoyer maintenant les modifications en attente' : 'Hors ligne : la synchronisation reprendra automatiquement';
  ui.countEl.textContent = query
    ? `${visible.length} résultat${visible.length > 1 ? 's' : ''} sur ${all.length} document${all.length > 1 ? 's' : ''}`
    : `${all.length} document${all.length > 1 ? 's' : ''}`;

  clear(ui.grid);
  if (!visible.length) {
    if (!all.length) {
      ui.grid.appendChild(el('div', { class: 'empty-state' },
        el('h2', { text: 'Commencez à écrire' }),
        el('p', { text: 'Créez un document vierge ou importez un fichier DOCX / TXT. Tout est enregistré sur cet appareil puis synchronisé avec votre compte.' }),
        el('div', { class: 'empty-actions' },
          el('button', { class: 'btn btn-primary', type: 'button', html: `${icon('plus')}<span>Nouveau document</span>`, onclick: () => createNewDocument() }),
          el('button', { class: 'btn', type: 'button', html: `${icon('upload')}<span>Importer un fichier</span>`, onclick: () => importFlow() })
        )
      ));
    } else {
      ui.grid.appendChild(el('div', { class: 'empty-state' },
        el('h2', { text: 'Aucun résultat' }),
        el('p', { text: `Aucun document ne correspond à « ${ui.searchInput.value.trim()} ».` }),
        el('div', { class: 'empty-actions' }, el('button', { class: 'btn', type: 'button', text: 'Effacer la recherche', onclick: () => { ui.searchInput.value = ''; renderDocsList(); ui.searchInput.focus(); } }))
      ));
    }
    return;
  }

  for (const doc of visible) {
    const stateName = syncStateOf(doc);
    const badgeMap = {
      conflict: ['badge-danger', 'Conflit à résoudre'],
      saving: ['badge-info', 'Enregistrement…'],
      saved: ['badge-ok', 'Synchronisé'],
      dirty: ['badge-warn', 'Non synchronisé'],
      offline: ['badge-warn', 'Hors ligne'],
      local: ['badge-info', 'Local uniquement'],
      error: ['badge-danger', 'Erreur de synchro']
    };
    const [badgeClass, badgeText] = badgeMap[stateName] || badgeMap.saved;
    const footNote = stateName === 'conflict'
      ? 'Modifié ici et sur le serveur : à résoudre'
      : stateName === 'local' ? 'Pas encore envoyé au serveur'
        : stateName === 'offline' || (stateName === 'dirty') ? 'En attente d’envoi'
          : stateName === 'error' ? 'Nouvel essai automatique'
            : stateName === 'saving' ? 'Envoi en cours…'
              : `Synchronisé ${doc.syncedAt || doc.updatedAt ? `· ${formatDate(doc.syncedAt || doc.updatedAt)}` : ''}`;

    const openBtn = el('button', { class: 'doc-card-open', type: 'button', 'aria-label': `Ouvrir « ${doc.title} »` },
      el('span', { class: 'doc-title', text: doc.title || 'Document sans titre' }),
      el('span', { class: 'doc-excerpt', text: doc.excerpt || 'Document vide — cliquez pour commencer à écrire.' })
    );
    const card = el('article', { class: 'doc-card', dataset: { id: doc.id, state: stateName } },
      openBtn,
      el('div', { class: 'doc-meta' },
        el('span', { text: `${formatNumber(doc.wordCount || 0)} mot${(doc.wordCount || 0) > 1 ? 's' : ''}` }),
        el('span', { text: `· Modifié ${formatDate(doc.updatedAt)}` }),
        el('span', { class: `badge ${badgeClass}`, text: badgeText })
      ),
      el('div', { class: 'doc-card-foot' },
        el('span', { class: 'doc-meta', style: 'margin:0', text: footNote }),
        el('div', { class: 'doc-card-actions' },
          el('button', { class: 'icon-btn', type: 'button', dataset: { action: 'rename' }, title: 'Renommer', 'aria-label': `Renommer « ${doc.title} »`, html: icon('pencil') }),
          el('button', { class: 'icon-btn', type: 'button', dataset: { action: 'delete' }, title: 'Supprimer', 'aria-label': `Supprimer « ${doc.title} »`, html: icon('trash') })
        )
      )
    );
    card.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (action) {
        event.stopPropagation();
        if (action.dataset.action === 'rename') renameDoc(doc.id);
        else if (action.dataset.action === 'delete') deleteDocById(doc.id);
        return;
      }
      openEditor(doc.id);
    });
    ui.grid.appendChild(card);
  }
}

/* ============================ Chargement / fusion ========================= */
async function loadLocalDocs() {
  const records = await localDb.getAllDocs();
  state.docs = new Map();
  if (!state.user) return;
  for (const rec of records) {
    if (rec.userId === state.user.id) state.docs.set(rec.id, normalizeLocalRecord(rec));
  }
}

async function adoptServerDoc(serverDoc) {
  const stats = statsOfContent(serverDoc.content);
  const rec = {
    id: serverDoc.id,
    userId: state.user.id,
    title: serverDoc.title,
    content: serverDoc.content,
    settings: normalizeSettingsClient(serverDoc.settings),
    version: serverDoc.version,
    createdAt: serverDoc.createdAt,
    updatedAt: serverDoc.updatedAt,
    dirty: false,
    localRev: 0,
    conflict: null,
    excerpt: stats.excerpt,
    wordCount: stats.words,
    syncedAt: nowIso(),
    lastError: null
  };
  state.docs.set(rec.id, rec);
  await localDb.putDoc(plainDoc(rec));
  return rec;
}

/** Recharge le cache local puis réconcilie avec le serveur sans jamais écraser une copie locale sale. */
async function refreshDocs() {
  if (!state.user || state.user.guest) return;
  const token = ++state.refreshToken;
  let serverDocs;
  try {
    const data = await api.listDocuments();
    serverDocs = data.documents || [];
  } catch (error) {
    if (token !== state.refreshToken) return;
    if (error instanceof ApiError && error.status === 401) { handleUnauthorized(); return; }
    state.offline = true;
    const existing = state.docs;
    await loadLocalDocs();
    // conserve les documents en cours de synchronisation ou créés pendant l'appel
    for (const doc of existing.values()) {
      if (doc.userId === state.user.id && !state.docs.has(doc.id) && (doc.dirty || state.syncing.has(doc.id))) state.docs.set(doc.id, doc);
    }
    updateDocsChrome();
    renderDocsList();
    return;
  }
  if (token !== state.refreshToken) return;
  state.offline = false;

  const local = await localDb.getAllDocs();
  const existing = new Map(state.docs);
  const localById = new Map();
  for (const rec of local) if (rec.userId === state.user.id) localById.set(rec.id, normalizeLocalRecord(rec));

  const next = new Map();
  for (const [id, rec] of localById) {
    const live = existing.get(id);
    next.set(id, live && (live.dirty || live.conflict || state.syncing.has(id)) ? live : rec);
  }
  for (const live of existing.values()) {
    if (live.userId === state.user.id && !next.has(live.id) && (state.syncing.has(live.id) || live.dirty)) next.set(live.id, live);
  }
  state.docs = next;

  const serverIds = new Set(serverDocs.map((d) => d.id));
  const toFetch = [];
  for (const summary of serverDocs) {
    const cached = state.docs.get(summary.id);
    if (!cached) { toFetch.push(summary); continue; }
    if (cached.dirty || cached.conflict || state.syncing.has(cached.id)) continue;
    // Le serveur répond parfois avant la fin de la propagation d'un enregistrement : une copie locale plus récente fait foi.
    if (cached.version > summary.version) continue;
    if (cached.version !== summary.version || cached.title !== summary.title || cached.updatedAt !== summary.updatedAt) toFetch.push(summary);
  }
  for (const doc of [...state.docs.values()]) {
    if (serverIds.has(doc.id)) continue;
    if (doc.dirty || doc.version === 0 || state.syncing.has(doc.id)) continue;
    // Document supprimé depuis un autre appareil et sans modification locale : retiré du cache.
    await localDb.deleteDoc(doc.id);
    state.docs.delete(doc.id);
  }

  const queue = [...toFetch];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const summary = queue.shift();
      if (token !== state.refreshToken) return;
      try {
        const { document: serverDoc } = await api.getDocument(summary.id);
        if (token !== state.refreshToken) return;
        await adoptServerDoc(serverDoc);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) { handleUnauthorized(); return; }
        // Erreur ponctuelle : le résumé du serveur permet au moins d'afficher le document.
        if (!state.docs.has(summary.id)) {
          state.docs.set(summary.id, normalizeLocalRecord({
            id: summary.id, userId: state.user.id, title: summary.title, content: emptyDoc(),
            version: summary.version, createdAt: summary.createdAt, updatedAt: summary.updatedAt,
            dirty: false, excerpt: summary.excerpt, wordCount: summary.wordCount, summaryOnly: true
          }));
        }
      }
    }
  });
  await Promise.all(workers);
  if (token !== state.refreshToken) return;
  if (state.view === 'docs') renderDocsList();
  syncAllPending();
}

/* ============================ Persistance locale ========================== */
async function persistDoc(id) {
  const doc = state.docs.get(id);
  if (!doc || !state.user || doc.userId !== state.user.id) return;
  const apiRef = state.currentId === id && state.view === 'editor' ? state.editorApi : null;
  if (apiRef) {
    const content = apiRef.getContent();
    doc.content = content;
    doc.title = apiRef.getTitle();
    doc.settings = apiRef.getSettings();
    const stats = statsOfContent(content);
    doc.excerpt = stats.excerpt;
    doc.wordCount = stats.words;
  } else {
    const stats = statsOfContent(doc.content);
    doc.excerpt = stats.excerpt;
    doc.wordCount = stats.words;
  }
  try {
    await localDb.putDoc(plainDoc(doc));
  } catch (error) {
    toast(`Enregistrement local impossible : ${error.message || 'stockage indisponible'}`, 'error');
  }
}

function schedulePersist(id, delay = AUTOSAVE_LOCAL_MS) {
  if (state.persistTimers.has(id)) clearTimeout(state.persistTimers.get(id));
  state.persistTimers.set(id, setTimeout(() => {
    state.persistTimers.delete(id);
    persistDoc(id);
  }, delay));
}

async function flushPersist(id) {
  if (state.persistTimers.has(id)) {
    clearTimeout(state.persistTimers.get(id));
    state.persistTimers.delete(id);
  }
  await persistDoc(id);
}

function cancelTimers(id) {
  if (state.persistTimers.has(id)) { clearTimeout(state.persistTimers.get(id)); state.persistTimers.delete(id); }
  if (state.syncTimers.has(id)) { clearTimeout(state.syncTimers.get(id)); state.syncTimers.delete(id); }
}

/* ================================ Synchro ================================= */
function scheduleSync(id, delay = AUTOSAVE_SERVER_MS) {
  if (state.syncTimers.has(id)) clearTimeout(state.syncTimers.get(id));
  state.syncTimers.set(id, setTimeout(() => {
    state.syncTimers.delete(id);
    syncDoc(id);
  }, delay));
}

function applyServerMeta(doc, serverDoc, revAtStart) {
  doc.version = serverDoc.version;
  doc.createdAt = serverDoc.createdAt || doc.createdAt;
  doc.syncedAt = nowIso();
  doc.conflict = null;
  doc.lastError = null;
  delete doc.rejected;
  if (doc.localRev === revAtStart) {
    doc.updatedAt = serverDoc.updatedAt;
    doc.title = serverDoc.title || doc.title;
    doc.dirty = false;
  } else {
    doc.dirty = true;
  }
}

async function reassignId(doc) {
  const oldId = doc.id;
  const newId = uuid();
  cancelTimers(oldId);
  await localDb.deleteDoc(oldId);
  state.docs.delete(oldId);
  doc.id = newId;
  state.docs.set(newId, doc);
  if (state.currentId === oldId) state.currentId = newId;
  await localDb.putDoc(plainDoc(doc));
  scheduleSync(newId, 150);
}

async function runSync(id, doc) {
  await flushPersist(id);
  const revAtStart = doc.localRev;
  const payloadBase = { title: doc.title, content: doc.content, settings: doc.settings };
  doc.lastError = null;
  delete doc.rejected;
  updateEditorSyncUi(doc);
  if (state.view === 'docs') renderDocsList();
  try {
    let result;
    try {
      if (doc.version === 0) {
        result = await api.createDocument({ id: doc.id, ...payloadBase });
      } else {
        result = await api.updateDocument(doc.id, { baseVersion: doc.version, ...payloadBase });
      }
    } catch (error) {
      // Document supprimé depuis un autre appareil (ou jamais créé faute de réponse) : on le recrée.
      if (error instanceof ApiError && error.status === 404 && doc.version > 0) {
        doc.version = 0;
        result = await api.createDocument({ id: doc.id, ...payloadBase });
      } else {
        throw error;
      }
    }
    const serverDoc = result.document;
    if (state.docs.get(id) !== doc) {
      // Le document a été supprimé sur cet appareil pendant l'envoi : on nettoie la copie serveur.
      try { await api.deleteDocument(doc.id); } catch { /* déjà supprimée ou hors ligne */ }
      return { ok: false, reason: 'deleted' };
    }
    applyServerMeta(doc, serverDoc, revAtStart);
    await localDb.putDoc(plainDoc(doc));
    if (state.currentId === id && state.view === 'editor' && state.editorApi) {
      state.editorApi.setSavedInfo(`Dernière synchronisation : ${formatDate(doc.syncedAt)}`);
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) { handleUnauthorized(); return { ok: false, reason: 'auth' }; }
      if ((error.code === 'CONFLICT' || error.code === 'ALREADY_EXISTS') && error.current) {
        doc.conflict = { server: error.current, detectedAt: nowIso() };
        doc.dirty = true;
        await localDb.putDoc(plainDoc(doc));
        if (state.currentId === id) updateEditorSyncUi(doc);
        if (state.view === 'docs') renderDocsList();
        if (state.currentId === id || state.view === 'docs') openConflictModal(id);
        return { ok: false, reason: 'conflict' };
      }
      if (error.code === 'ID_CONFLICT') {
        await reassignId(doc);
        return { ok: false, reason: 'retry' };
      }
      doc.lastError = error.message || 'Erreur de synchronisation.';
      if (error.status === 422 || error.status === 413) {
        doc.rejected = true;
        await localDb.putDoc(plainDoc(doc));
        toast(`Enregistrement refusé par le serveur : ${doc.lastError}`, 'error');
      }
      updateEditorSyncUi(doc);
      if (state.view === 'docs') renderDocsList();
      return { ok: false, reason: error.isNetwork ? 'network' : 'error' };
    }
    doc.lastError = error?.message || 'Erreur inconnue';
    updateEditorSyncUi(doc);
    if (state.view === 'docs') renderDocsList();
    return { ok: false, reason: 'error' };
  }
}

function syncDoc(id) {
  if (state.user?.guest) return Promise.resolve({ ok: false, reason: 'guest-local-only' });
  const doc = state.docs.get(id);
  if (!doc || !state.user || doc.userId !== state.user.id) return Promise.resolve({ ok: false, reason: 'missing' });
  if (doc.conflict) { updateEditorSyncUi(doc); return Promise.resolve({ ok: false, reason: 'conflict' }); }
  if (!doc.dirty && doc.version > 0) { updateEditorSyncUi(doc); return Promise.resolve({ ok: true }); }
  if (state.syncing.has(id)) {
    state.syncQueued.add(id);
    return state.syncing.get(id);
  }
  if (!navigator.onLine) {
    if (state.currentId === id) updateEditorSyncUi(doc);
    return Promise.resolve({ ok: false, reason: 'offline' });
  }
  const promise = runSync(id, doc);
  state.syncing.set(id, promise);
  if (state.currentId === id) updateEditorSyncUi(doc);
  if (state.view === 'docs') renderDocsList();
  return promise.finally(() => {
    state.syncing.delete(id);
    const current = state.docs.get(id);
    if (state.syncQueued.has(id)) {
      state.syncQueued.delete(id);
      if (current && current.dirty && !current.conflict && navigator.onLine) syncDoc(id);
    }
    if (state.currentId === id) updateEditorSyncUi(current);
    if (state.view === 'docs') renderDocsList();
  });
}

async function syncAllPending() {
  if (!state.user || !navigator.onLine) return;
  const pending = [...state.docs.values()].filter((doc) => doc.userId === state.user.id && doc.dirty && !doc.conflict && !doc.rejected && !state.syncing.has(doc.id));
  for (const doc of pending) {
    if (!navigator.onLine) break;
    // eslint-disable-next-line no-await-in-loop
    await syncDoc(doc.id);
  }
}

function updateEditorSyncUi(doc) {
  if (state.view !== 'editor' || !state.editorApi || !doc || doc.id !== state.currentId) return;
  state.editorApi.setSyncState(syncStateOf(doc));
}

function docStateFor(id) {
  return syncStateOf(state.docs.get(id));
}

/* ============================ Conflits de version ========================= */
function applyServerToLocal(doc, serverDoc) {
  const stats = statsOfContent(serverDoc.content);
  doc.title = serverDoc.title || 'Document sans titre';
  doc.content = serverDoc.content;
  doc.settings = normalizeSettingsClient(serverDoc.settings);
  doc.version = serverDoc.version;
  doc.createdAt = serverDoc.createdAt || doc.createdAt;
  doc.updatedAt = serverDoc.updatedAt;
  doc.dirty = false;
  doc.conflict = null;
  doc.lastError = null;
  delete doc.rejected;
  doc.excerpt = stats.excerpt;
  doc.wordCount = stats.words;
  doc.syncedAt = nowIso();
  if (state.currentId === doc.id && state.view === 'editor' && state.editorApi) {
    state.editorApi.setDocument({ title: doc.title, content: doc.content, settings: doc.settings });
    state.editorApi.setSavedInfo(`Dernière synchronisation : ${formatDate(doc.syncedAt)}`);
    updateEditorSyncUi(doc);
  }
}

async function resolveConflictKeepMine(doc, buttons) {
  const server = doc.conflict.server;
  await flushPersist(doc.id);
  const revAtStart = doc.localRev;
  const payload = { baseVersion: server.version, title: doc.title, content: doc.content, settings: doc.settings };
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const { document: updated } = await api.updateDocument(doc.id, payload);
    applyServerMeta(doc, updated, revAtStart);
    await localDb.putDoc(plainDoc(doc));
    state.conflictModalFor = null;
    closeModal();
    toast('Votre version a été enregistrée sur le serveur.');
    if (state.currentId === doc.id) {
      updateEditorSyncUi(doc);
      state.editorApi?.setSavedInfo(`Dernière synchronisation : ${formatDate(doc.syncedAt)}`);
    }
    if (doc.dirty) scheduleSync(doc.id, 200);
    if (state.view === 'docs') renderDocsList();
  } catch (error) {
    buttons.forEach((b) => { b.disabled = false; });
    if (error instanceof ApiError && error.status === 401) { handleUnauthorized(); return; }
    if (error instanceof ApiError && error.code === 'CONFLICT' && error.current) {
      // Le serveur a encore évolué : on montre le nouvel état, toujours sans rien écraser.
      doc.conflict = { server: error.current, detectedAt: nowIso() };
      await localDb.putDoc(plainDoc(doc));
      state.conflictModalFor = null;
      closeModal();
      setTimeout(() => openConflictModal(doc.id), 80);
      return;
    }
    toast(`Enregistrement impossible : ${error.message || 'serveur injoignable.'} Votre version reste conservée sur cet appareil.`, 'error');
  }
}

async function resolveConflictUseServer(doc) {
  const server = doc.conflict?.server;
  if (!server) return;
  applyServerToLocal(doc, server);
  await localDb.putDoc(plainDoc(doc));
  state.conflictModalFor = null;
  closeModal();
  toast('Version du serveur chargée dans le document.');
  if (state.view === 'docs') renderDocsList();
}

async function resolveConflictSaveCopy(doc, buttons) {
  const server = doc.conflict?.server;
  if (!server) return;
  buttons.forEach((b) => { b.disabled = true; });
  const copyId = uuid();
  const copyTitle = `${doc.title} (copie en conflit)`.slice(0, 160);
  await flushPersist(doc.id);
  try {
    const { document: created } = await api.createDocument({ id: copyId, title: copyTitle, content: doc.content, settings: doc.settings });
    const stats = statsOfContent(created.content);
    const copy = {
      id: created.id,
      userId: state.user.id,
      title: created.title,
      content: created.content,
      settings: normalizeSettingsClient(created.settings),
      version: created.version,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      dirty: false,
      localRev: 0,
      conflict: null,
      excerpt: stats.excerpt,
      wordCount: stats.words,
      syncedAt: nowIso(),
      lastError: null
    };
    state.docs.set(copy.id, copy);
    await localDb.putDoc(plainDoc(copy));
    applyServerToLocal(doc, server);
    await localDb.putDoc(plainDoc(doc));
    state.conflictModalFor = null;
    closeModal();
    toast(`Votre version est enregistrée dans un nouveau document : « ${copy.title} ». Le document d’origine reprend la version du serveur.`);
    if (state.view === 'docs') renderDocsList();
  } catch (error) {
    buttons.forEach((b) => { b.disabled = false; });
    if (error instanceof ApiError && error.status === 401) { handleUnauthorized(); return; }
    toast(`Création de la copie impossible : ${error.message || 'serveur injoignable.'} Aucune version n’a été modifiée.`, 'error');
  }
}

function openConflictModal(id) {
  const doc = state.docs.get(id);
  if (!doc || !doc.conflict || !state.user) return;
  if (state.conflictModalFor === id && document.querySelector('.modal-backdrop')) return;
  state.conflictModalFor = id;
  const server = doc.conflict.server;
  const stats = statsOfContent(doc.content);
  const mine = excerptForCompare(doc.content);
  const theirs = excerptForCompare(server.content);
  const serverSummary = server.summary || { wordCount: server.wordCount, updatedAt: server.updatedAt, excerpt: server.excerpt };
  const buttons = [];
  const keepMine = el('button', { class: 'btn btn-primary', type: 'button', text: 'Garder ma version', title: 'Enregistrer votre version sur le serveur, par-dessus la version distante', onclick: () => resolveConflictKeepMine(doc, buttons) });
  const useServer = el('button', { class: 'btn', type: 'button', text: 'Utiliser la version du serveur', title: 'Remplacer le contenu de cet appareil par la version du serveur', onclick: () => resolveConflictUseServer(doc) });
  const saveCopy = el('button', { class: 'btn btn-soft', type: 'button', text: 'Enregistrer comme copie', title: 'Créer un nouveau document avec votre version et reprendre la version du serveur pour celui-ci', onclick: () => resolveConflictSaveCopy(doc, buttons) });
  buttons.push(keepMine, useServer, saveCopy);

  const body = el('div', {},
    el('p', { class: 'modal-wide-copy', text: 'Ce document a été modifié ailleurs (autre appareil ou autre onglet) pendant que vous le modifiiez ici. Rien n’a été écrasé : choisissez ce que vous voulez conserver.' }),
    el('div', { class: 'conflict-grid' },
      el('div', { class: 'conflict-col', dataset: { side: 'mine' } },
        el('h3', { text: 'Votre version (sur cet appareil)' }),
        el('p', { text: `Modifiée ${formatDate(doc.updatedAt)} · ${formatNumber(stats.words)} mots` }),
        el('div', { class: 'conflict-excerpt', text: mine })
      ),
      el('div', { class: 'conflict-col', dataset: { side: 'server' } },
        el('h3', { text: 'Version du serveur' }),
        el('p', { text: `Version ${server.version} · modifiée ${formatDate(serverSummary.updatedAt || server.updatedAt)} · ${formatNumber(serverSummary.wordCount ?? 0)} mots` }),
        el('div', { class: 'conflict-excerpt', text: theirs })
      )
    ),
    el('p', { class: 'field-hint', style: 'margin:0', text: '« Garder ma version » enregistre votre texte comme nouvelle version du document. « Utiliser la version du serveur » remplace le contenu de cet appareil. « Enregistrer comme copie » conserve les deux : votre version devient un nouveau document.' })
  );
  openModal({
    title: 'Conflit de synchronisation',
    body,
    dismissible: true,
    footer: [
      el('span', { class: 'modal-wide-copy', style: 'font-size:12px;margin-right:auto', text: 'Vous pouvez fermer et décider plus tard.' }),
      saveCopy, useServer, keepMine
    ],
    onClose: () => { if (state.conflictModalFor === id) state.conflictModalFor = null; }
  });
}

/* ================================== Éditeur =============================== */
function markDocChanged(id) {
  const doc = state.docs.get(id);
  const apiRef = state.editorApi;
  if (!doc || !apiRef || state.currentId !== id) return;
  doc.title = apiRef.getTitle();
  doc.settings = apiRef.getSettings();
  doc.dirty = true;
  doc.localRev = (doc.localRev || 0) + 1;
  doc.updatedAt = nowIso();
  delete doc.lastError;
  delete doc.rejected;
  updateEditorSyncUi(doc);
  schedulePersist(id);
  scheduleSync(id, AUTOSAVE_SERVER_MS);
}

async function openEditor(id) {
  if (state.currentId === id && state.view === 'editor') return;
  await leaveEditor();
  let doc = state.docs.get(id);
  if (!doc) {
    try {
      const { document: serverDoc } = await api.getDocument(id);
      doc = await adoptServerDoc(serverDoc);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { handleUnauthorized(); return; }
      toast('Document introuvable.', 'error');
      if (state.view === 'docs') renderDocsList();
      return;
    }
  }
  state.currentId = id;
  state.view = 'editor';
  state.docsUi = null;
  closePopover();
  clear(appRoot);
  document.body.dataset.view = 'editor';

  state.editorApi = createEditorView({
    mount: appRoot,
    doc,
    handlers: {
      onChange: () => markDocChanged(id),
      onTitleChange: () => markDocChanged(id),
      onSettingsChange: () => markDocChanged(id),
      onBack: () => onEditorBack(),
      onSyncClick: () => onSyncButtonClick(id),
      onImport: () => importFlow(),
      onToggleTheme: () => toggleTheme(),
      getTitle: () => state.docs.get(id)?.title || doc.title || 'Document sans titre',
      onSaveNow: () => saveNow(id),
      onRestore: (version) => restoreVersionIntoEditor(id, version),
      onUnauthorized: () => handleUnauthorized()
    }
  });
  state.editorApi.setThemeIcon(state.theme === 'dark');
  updateEditorSyncUi(doc);
  state.editorApi.setSavedInfo(doc.syncedAt ? `Dernière synchronisation : ${formatDate(doc.syncedAt)}` : 'Pas encore synchronisé');
  if (doc.conflict) setTimeout(() => openConflictModal(id), 250);
  if (doc.summaryOnly) {
    try {
      const { document: serverDoc } = await api.getDocument(id);
      applyServerToLocal(doc, serverDoc);
      await localDb.putDoc(plainDoc(doc));
      state.editorApi.setDocument({ title: doc.title, content: doc.content, settings: doc.settings });
    } catch { /* reste en l'état, la synchronisation signalera l'erreur */ }
  }
}

async function leaveEditor() {
  if (state.view !== 'editor') return;
  const id = state.currentId;
  if (id && state.editorApi) await flushPersist(id);
  if (state.editorApi) { try { state.editorApi.destroy(); } catch { /* ignore */ } }
  state.editorApi = null;
  state.currentId = null;
}

async function onEditorBack() {
  const id = state.currentId;
  await leaveEditor();
  renderDocs();
  const doc = id ? state.docs.get(id) : null;
  if (doc && doc.dirty && !doc.conflict && navigator.onLine) {
    // On termine l'envoi de la dernière saisie avant de rafraîchir la liste (évite toute course de versions).
    await syncDoc(id);
  }
  await refreshDocs();
}

function onSyncButtonClick(id) {
  const doc = state.docs.get(id);
  if (!doc) return;
  if (doc.conflict) { openConflictModal(id); return; }
  if (!navigator.onLine) {
    toast('Vous êtes hors ligne : la synchronisation reprendra automatiquement au retour de la connexion.', 'info');
    return;
  }
  if (!doc.dirty && doc.version > 0) { toast('Document à jour sur le serveur.'); return; }
  syncDoc(id);
}

async function saveNow(id) {
  const doc = state.docs.get(id);
  if (!doc) return;
  if (state.syncTimers.has(id)) { clearTimeout(state.syncTimers.get(id)); state.syncTimers.delete(id); }
  await flushPersist(id);
  if (doc.conflict) { openConflictModal(id); return; }
  if (!navigator.onLine) {
    toast('Hors ligne : enregistré sur cet appareil. La synchronisation se fera au retour de la connexion.', 'info');
    return;
  }
  const result = await syncDoc(id);
  if (result?.ok && state.docs.get(id) && !state.docs.get(id).dirty) toast('Document synchronisé.');
  else if (result?.reason === 'network') toast('Serveur injoignable : enregistré sur cet appareil, nouvel essai automatique.', 'error');
  else if (result?.reason === 'error') toast('La synchronisation a échoué : le document reste enregistré sur cet appareil.', 'error');
}

function restoreVersionIntoEditor(id, versionData) {
  const doc = state.docs.get(id);
  if (!doc || !state.editorApi) return;
  // valider la structure en la chargeant dans l'éditeur (setDocument) : le serveur a déjà validé cette version.
  state.editorApi.setDocument({ title: versionData.title, content: versionData.content, settings: versionData.settings });
  doc.conflict = null;
  markDocChanged(id);
  toast(`Version ${versionData.fromVersion} restaurée. Elle sera enregistrée comme nouvelle version.`);
}

/* =============================== Actions docs ============================= */
async function createNewDocument() {
  if (!state.user) return;
  await leaveEditor();
  const doc = makeLocalDoc({});
  doc.origin = 'new';
  await localDb.putDoc(plainDoc(doc));
  state.docs.set(doc.id, doc);
  await openEditor(doc.id);
  scheduleSync(doc.id, 1200);
}

async function renameDoc(id) {
  const doc = state.docs.get(id);
  if (!doc) return;
  const input = el('input', { class: 'input', id: 'rename-input', type: 'text', maxlength: '160', value: doc.title, 'data-autofocus': '' });
  const errorEl = el('p', { class: 'field-error', hidden: true });
  const apply = async () => {
    const title = input.value.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!title) { errorEl.textContent = 'Le titre ne peut pas être vide.'; errorEl.hidden = false; input.focus(); return; }
    modal.close();
    if (title === doc.title) return;
    doc.title = title;
    doc.dirty = true;
    doc.localRev = (doc.localRev || 0) + 1;
    doc.updatedAt = nowIso();
    delete doc.lastError;
    delete doc.rejected;
    await localDb.putDoc(plainDoc(doc));
    if (state.currentId === id && state.editorApi) {
      state.editorApi.setTitle(title);
      markDocChanged(id);
      updateEditorSyncUi(doc);
    }
    renderDocsList();
    scheduleSync(id, 300);
  };
  const modal = openModal({
    title: 'Renommer le document',
    body: el('div', { class: 'field' }, el('label', { for: 'rename-input', text: 'Titre du document' }), input, errorEl),
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Annuler', onclick: () => modal.close() }),
      el('button', { class: 'btn btn-primary', type: 'button', text: 'Renommer', onclick: apply })
    ]
  });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); apply(); } });
}

async function deleteDocById(id) {
  const doc = state.docs.get(id);
  if (!doc) return;
  if (doc.version === 0) {
    const ok = await confirmDialog({
      title: 'Supprimer ce document ?',
      message: `« ${doc.title} » n’a jamais été envoyé sur le serveur : il sera définitivement supprimé de cet appareil.`,
      confirmLabel: 'Supprimer', danger: true
    });
    if (!ok) return;
    cancelTimers(id);
    await localDb.deleteDoc(id);
    state.docs.delete(id);
    renderDocsList();
    toast('Document supprimé.');
    return;
  }
  if (!navigator.onLine) {
    toast('La suppression d’un document synchronisé nécessite une connexion. Réessayez une fois en ligne.', 'error');
    return;
  }
  const ok = await confirmDialog({
    title: 'Supprimer définitivement ce document ?',
    message: `« ${doc.title} » et son historique de versions seront supprimés du serveur et de cet appareil. Cette action est irréversible.${doc.dirty ? ' Les modifications non synchronisées seront perdues.' : ''}`,
    confirmLabel: 'Supprimer définitivement', danger: true
  });
  if (!ok) return;
  try {
    await api.deleteDocument(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { handleUnauthorized(); return; }
    if (!(error instanceof ApiError && error.status === 404)) {
      toast(error?.message || 'Suppression impossible : réessayez.', 'error');
      return;
    }
  }
  cancelTimers(id);
  if (state.syncing.has(id)) state.syncQueued.delete(id);
  await localDb.deleteDoc(id);
  state.docs.delete(id);
  renderDocsList();
  toast('Document supprimé.');
}

/* ================================== Import ================================ */
async function importFlow() {
  let picked;
  try {
    picked = await pickFile(
      [{ name: 'Documents pris en charge (DOCX, TXT)', extensions: ['docx', 'txt'] }],
      '.docx,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain'
    );
  } catch (error) {
    toast(`Sélection de fichier impossible : ${error.message || 'erreur inconnue'}`, 'error');
    return;
  }
  if (!picked) return;
  if (picked.error) { toast(picked.error, 'error'); return; }
  const name = String(picked.name || 'import');
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (!['docx', 'txt'].includes(ext)) {
    toast('Format non pris en charge. Elen Docs importe les fichiers .docx et .txt.', 'error');
    return;
  }
  let content;
  let warnings = [];
  try {
    if (ext === 'docx') {
      const result = await importDocxBytes(picked.bytes);
      content = result.content;
      warnings = [...result.warnings, ...result.messages.map((message) => `Conversion DOCX : ${message}`)];
    } else {
      content = importTxtBytes(picked.bytes).content;
    }
  } catch (error) {
    toast(error.message || 'Import impossible : fichier illisible.', 'error');
    return;
  }
  if (!state.user) return;
  const title = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Document importé';
  const doc = makeLocalDoc({ title, content });
  doc.origin = 'import';
  doc.dirty = true;
  doc.version = 0;
  doc.localRev = 1;
  await localDb.putDoc(plainDoc(doc));
  state.docs.set(doc.id, doc);
  await openEditor(doc.id);
  scheduleSync(doc.id, 900);
  if (warnings.length) {
    const list = el('ul', { style: 'margin:0 0 12px;padding-left:20px;line-height:1.6;font-size:13.5px;color:var(--ink-2);max-height:260px;overflow:auto' });
    for (const warning of warnings.slice(0, 20)) list.appendChild(el('li', { text: warning.slice(0, 400) }));
    if (warnings.length > 20) list.appendChild(el('li', { text: `… et ${warnings.length - 20} autre(s) message(s) de conversion.` }));
    openModal({
      title: 'Import terminé : certains éléments n’ont pas pu être conservés',
      body: el('div', {},
        el('p', { class: 'modal-wide-copy', text: `Le document « ${doc.title} » a été créé à partir de votre fichier. La conversion conserve le texte, les titres, les listes, les tableaux, les images intégrées et les liens, mais pas les mises en page complexes (colonnes, zones de texte, en-têtes et pieds de page, styles personnalisés). Voici ce qui a été signalé :` }),
        list
      ),
      footer: el('button', { class: 'btn btn-primary', type: 'button', text: 'Compris', 'data-autofocus': '', onclick: () => closeModal() })
    });
  } else {
    toast(`« ${doc.title} » importé. Il a été ajouté à vos documents.`);
  }
}

/* ================================== Session =============================== */
function handleUnauthorized() {
  if (state.unauthorizedHandled) return;
  state.unauthorizedHandled = true;
  const pendingCount = pendingDocsForUser().length;
  (async () => {
    const id = state.currentId;
    if (id && state.editorApi) { try { await flushPersist(id); } catch { /* ignore */ } }
    if (state.editorApi) { try { state.editorApi.destroy(); } catch { /* ignore */ } }
    state.editorApi = null;
    state.currentId = null;
    state.docsUi = null;
    clearStoredSession();
    renderAuth({
      notice: pendingCount
        ? `Votre session a expiré. Reconnectez-vous : ${pendingCount} document(s) modifié(s) sur cet appareil seront synchronisés automatiquement.`
        : 'Votre session a expiré. Reconnectez-vous pour retrouver vos documents.'
    });
    state.unauthorizedHandled = false;
  })();
}

async function logoutFlow() {
  await leaveEditor();
  if (!state.user) return;
  const pending = pendingDocsForUser();
  if (pending.length) {
    const ok = await confirmDialog({
      title: 'Se déconnecter ?',
      message: `${pending.length} document${pending.length > 1 ? 's comportent' : ' comporte'} des modifications non encore synchronisées. Elles restent enregistrées sur cet appareil et seront envoyées automatiquement à votre prochaine connexion.`,
      confirmLabel: 'Se déconnecter'
    });
    if (!ok) return;
  }
  let serverLogoutOk = true;
  try { await api.logout(); } catch { serverLogoutOk = false; }
  await clearStoredSession();
  await forgetProfile();
  await pruneOwnDocsFromMemory();
  state.currentId = null;
  state.docsUi = null;
  closeModal(); closePopover();
  renderAuth({
    notice: serverLogoutOk
      ? 'Vous êtes déconnecté. Vos documents sont conservés sur le serveur.'
      : 'Déconnexion locale effectuée, mais le serveur est injoignable : si la session reste active, reconnectez-vous puis déconnectez-vous une fois en ligne.',
    offline: !serverLogoutOk
  });
}

async function pruneOwnDocsFromMemory() {
  // Les documents locaux restent sur l'appareil, rattachés à leur compte (userId) ; aucun autre compte ne peut les voir.
  state.docs = new Map();
}

/* ============================ Événements réseau =========================== */
function onOffline() {
  toast('Vous êtes hors ligne : les modifications restent enregistrées sur cet appareil.', 'info');
  if (state.view === 'docs') updateDocsChrome();
  if (state.view === 'docs') renderDocsList();
  if (state.view === 'editor' && state.currentId) updateEditorSyncUi(state.docs.get(state.currentId));
}

function onOnline() {
  if (!state.user || state.user.guest) return;
  toast('Connexion rétablie : synchronisation des documents…', 'info', 2600);
  state.offline = false;
  if (state.view === 'docs') {
    updateDocsChrome();
    refreshDocs();
  } else if (state.view === 'editor') {
    if (state.currentId) updateEditorSyncUi(state.docs.get(state.currentId));
    syncAllPending();
  }
}

function retryPending() {
  if (!state.user || !navigator.onLine || state.unauthorizedHandled) return;
  for (const doc of state.docs.values()) {
    if (doc.userId !== state.user.id) continue;
    if (!doc.dirty || doc.conflict || doc.rejected || state.syncing.has(doc.id)) continue;
    if (doc.lastError) syncDoc(doc.id);
  }
}

/* ============================== Démarrage ================================= */
function registerServiceWorker() {
  if (!import.meta.env.PROD || isDesktop || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* coque hors ligne indisponible, l'application fonctionne quand même */ });
  });
}

async function boot() {
  initTheme();
  registerServiceWorker();
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('blur', () => { if (state.view === 'editor' && state.currentId) schedulePersist(state.currentId, 0); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.view === 'editor' && state.currentId) schedulePersist(state.currentId, 0);
  });
  setInterval(retryPending, 15000);

  renderLoading();
  const result = await initSession();
  if (result.user) {
    state.user = result.user;
    if (result.guestMode || result.user.guest) {
      state.offline = true;
      await loadLocalDocs();
      renderDocs();
      toast('Votre espace invité est prêt. Les documents restent sur cet appareil.', 'info', 4200);
    } else if (result.offlineMode) {
      state.offline = true;
      await loadLocalDocs();
      renderDocs();
      toast('Serveur injoignable : vous êtes en mode hors ligne. Vos documents restent disponibles.', 'info', 4200);
    } else {
      state.offline = false;
      renderDocs();
      await refreshDocs();
    }
  } else if (result.offlineMode) {
    renderAuth({ notice: 'Serveur injoignable et aucune session hors ligne disponible sur cet appareil. Reconnectez-vous dès que le serveur répond.', offline: true });
  } else {
    renderAuth({ notice: result.error || '' });
  }
  document.body.dataset.ready = '1';
}

boot().catch((error) => {
  console.error('[elen-docs] erreur au démarrage', error);
  renderAuth({ notice: `Erreur au démarrage : ${error?.message || 'inconnue'}. Rechargez la page.` });
});
