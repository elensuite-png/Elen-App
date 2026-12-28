/* Vue « Éditeur » : en-tête (titre, synchro, mise en page, historique, export),
   barre d'outils, feuille A4, recherche/remplacement, assistant IA et barre d'état.
   L'éditeur réel est Tiptap/ProseMirror ; ce module ne fait que câbler l'interface. */
import { Editor, generateHTML } from '@tiptap/core';
import { editorExtensions, refreshTocs } from './extensions.js';
import { initToolbar } from './toolbar.js';
import { initAiPanel } from '../lib/ai.js';
import { api } from '../lib/api.js';
import { bytesToBase64 } from '../lib/desktop.js';
import {
  exportDocx, exportTxt, openPrintPreview, pickFile, saveBytes, safeFilename
} from '../lib/exim.js';
import {
  icon, el, clear, toast, openPopover, closePopover, menuItem, openModal, confirmDialog, formatDate, formatNumber
} from '../lib/ui.js';

export const DEFAULT_SETTINGS = {
  pageSize: 'A4',
  orientation: 'portrait',
  margins: { top: 20, right: 20, bottom: 20, left: 20 },
  fontFamily: 'Satoshi',
  fontSize: 11,
  lineHeight: 1.5,
  paragraphSpacing: 8,
  header: { enabled: false, text: '' },
  footer: { enabled: true, text: '', pageNumbers: true }
};

const clampNum = (value, min, max, fallback) => {
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
};

export function normalizeSettingsClient(input) {
  const src = input && typeof input === 'object' ? input : {};
  const m = src.margins && typeof src.margins === 'object' ? src.margins : {};
  const h = src.header && typeof src.header === 'object' ? src.header : {};
  const f = src.footer && typeof src.footer === 'object' ? src.footer : {};
  const d = DEFAULT_SETTINGS;
  const clean = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return {
    pageSize: 'A4',
    orientation: src.orientation === 'landscape' ? 'landscape' : 'portrait',
    margins: {
      top: clampNum(m.top, 5, 60, 20), right: clampNum(m.right, 5, 60, 20),
      bottom: clampNum(m.bottom, 5, 60, 20), left: clampNum(m.left, 5, 60, 20)
    },
    fontFamily: ['Satoshi', 'Georgia', 'Times New Roman', 'Arial', 'Courier New'].includes(src.fontFamily) ? src.fontFamily : d.fontFamily,
    fontSize: clampNum(src.fontSize, 8, 36, d.fontSize),
    lineHeight: clampNum(src.lineHeight, 1, 3, d.lineHeight),
    paragraphSpacing: clampNum(src.paragraphSpacing, 0, 36, d.paragraphSpacing),
    header: { enabled: h.enabled === true, text: clean(h.text, 200) },
    footer: {
      enabled: f.enabled === true,
      text: clean(f.text, 200),
      pageNumbers: f.pageNumbers === undefined ? true : f.pageNumbers === true
    }
  };
}

export function countWordsOf(doc) {
  const text = doc.textBetween(0, doc.content.size, ' ');
  const matches = text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return { words: matches ? matches.length : 0, chars: text.replace(/\s+/g, '').length };
}

const FONT_STACKS = {
  'Satoshi': '"Satoshi", "Segoe UI", sans-serif',
  'Georgia': 'Georgia, "Times New Roman", serif',
  'Times New Roman': '"Times New Roman", Times, serif',
  'Arial': 'Arial, Helvetica, sans-serif',
  'Courier New': '"Courier New", Courier, monospace'
};

function warningListModal(title, warnings, savedPath) {
  const list = el('ul', { style: 'margin:0;padding-left:20px;line-height:1.6;font-size:14px;color:var(--ink-2)' });
  for (const warning of warnings) list.appendChild(el('li', { text: warning }));
  openModal({
    title,
    body: el('div', {}, el('p', { class: 'modal-wide-copy', text: savedPath ? `Fichier enregistré : ${savedPath}` : 'Le fichier a été produit, avec les réserves suivantes :' }), list),
    footer: el('button', { class: 'btn btn-primary', type: 'button', text: 'Compris', 'data-autofocus': '', onclick: () => document.querySelector('.modal-backdrop .icon-btn')?.click() })
  });
}

function setNested(obj, path, value) {
  const parts = path.split('.');
  let cursor = obj;
  for (let i = 0; i < parts.length - 1; i += 1) cursor = cursor[parts[i]];
  cursor[parts[parts.length - 1]] = value;
}

/* ============================== Recherche ================================= */
const SEP = '\u0000';

function buildSearchModel(doc) {
  const segments = [];
  let raw = '';
  const blockTypes = new Set(['paragraph', 'heading', 'codeBlock']);
  doc.descendants((node, pos) => {
    if (node.isText) {
      segments.push({ start: raw.length, end: raw.length + node.text.length, pos });
      raw += node.text;
      return true;
    }
    if (node.type.name === 'hardBreak') {
      segments.push({ start: raw.length, end: raw.length + 1, pos, br: true });
      raw += '\n';
      return false;
    }
    if (blockTypes.has(node.type.name)) raw += SEP;
    return true;
  });
  if (raw.endsWith(SEP)) raw = raw.slice(0, -1);
  return { raw, segments };
}

function lowerWithMap(text) {
  let low = '';
  const map = [];
  for (let i = 0; i < text.length; i += 1) {
    const l = text[i].toLowerCase();
    low += l;
    for (let k = 0; k < l.length; k += 1) map.push(i);
  }
  map.push(text.length);
  return { low, map };
}

function findMatches(doc, query) {
  const q = String(query || '');
  if (!q.trim()) return [];
  const { raw, segments } = buildSearchModel(doc);
  const { low, map } = lowerWithMap(raw);
  const qLow = q.toLowerCase();
  const matches = [];
  let from = 0;
  for (let guard = 0; guard < 5000; guard += 1) {
    const at = low.indexOf(qLow, from);
    if (at < 0) break;
    const origFrom = map[at];
    const origTo = map[at + qLow.length - 1] + 1;
    const seg = segments.find((s) => !s.br && origFrom >= s.start && origTo <= s.end);
    if (seg) {
      matches.push({ from: seg.pos + (origFrom - seg.start), to: seg.pos + (origTo - seg.start), start: origFrom, end: origTo });
    }
    from = at + Math.max(1, qLow.length);
  }
  return matches;
}

/* ================================ Vue ==================================== */
export function createEditorView({ mount, doc, handlers = {} }) {
  let settings = normalizeSettingsClient(doc.settings);
  let currentTitle = doc.title || 'Document sans titre';
  let aiOpen = false;
  let aiApi = null;
  let suppressChange = false;
  let destroyed = false;
  let countsTimer = null;
  let tocTimer = null;
  let findTimer = null;
  let lastMtime = 0;
  const find = { open: false, query: '', matches: [], index: -1 };

  mount.innerHTML = `
    <div class="view editor-view" id="editor-view">
      <header class="editor-bar">
        <button class="icon-btn" type="button" id="ed-back" title="Retour aux documents" aria-label="Retour aux documents">${icon('arrow-left')}</button>
        <input class="editor-title" id="ed-title" type="text" maxlength="160" autocomplete="off" spellcheck="false" aria-label="Titre du document" placeholder="Document sans titre" />
        <div class="editor-bar-actions">
          <button class="sync-btn" type="button" id="ed-sync" data-state="saved" title="État de la synchronisation"><span class="sync-dot"></span><span id="ed-sync-label">Synchronisé</span></button>
          <button class="icon-btn hide-sm" type="button" id="ed-settings" title="Mise en page : marges, orientation, polices, en-tête et pied de page" aria-label="Mise en page">${icon('sliders')}</button>
          <button class="icon-btn" type="button" id="ed-history" title="Historique des versions" aria-label="Historique des versions">${icon('history')}</button>
          <button class="btn btn-sm" type="button" id="ed-export" aria-haspopup="menu" aria-expanded="false" title="Importer ou exporter">${icon('download')}<span class="hide-sm">Exporter</span>${icon('chevron-down')}</button>
          <button class="icon-btn" type="button" id="ed-theme" title="Changer de thème" aria-label="Changer de thème"></button>
        </div>
      </header>
      <div class="toolbar" id="ed-toolbar" role="toolbar" aria-label="Mise en forme"></div>
      <div class="find-bar" id="ed-find" hidden role="search" aria-label="Rechercher et remplacer">
        <input class="input" id="find-q" type="search" placeholder="Rechercher…" aria-label="Rechercher dans le document" autocomplete="off" />
        <input class="input" id="find-r" type="text" placeholder="Remplacer par…" aria-label="Remplacer par" autocomplete="off" />
        <span class="find-count" id="find-count" role="status">0 résultat</span>
        <button class="btn btn-sm" type="button" id="find-prev" title="Résultat précédent (Maj+Entrée)">Précédent</button>
        <button class="btn btn-sm" type="button" id="find-next" title="Résultat suivant (Entrée)">Suivant</button>
        <button class="btn btn-sm" type="button" id="find-replace">Remplacer</button>
        <button class="btn btn-sm" type="button" id="find-replace-all">Tout remplacer</button>
        <button class="icon-btn" type="button" id="find-close" aria-label="Fermer la recherche">${icon('x')}</button>
      </div>
      <div class="editor-workspace">
        <div class="editor-scroll" id="ed-scroll">
          <div class="sheet-wrap">
            <div class="sheet" id="ed-sheet"><div id="ed-mount"></div></div>
          </div>
        </div>
        <aside class="ai-panel" id="ed-ai" hidden aria-label="Assistant IA"></aside>
      </div>
      <footer class="statusbar">
        <span id="ed-count" aria-live="off"></span>
        <span class="hide-sm" id="ed-page-info"></span>
        <span class="spacer"></span>
        <span class="hide-sm" id="ed-saved-info"></span>
      </footer>
    </div>`;

  const $ = (sel) => mount.querySelector(sel);
  const viewEl = $('#editor-view');
  const titleInput = $('#ed-title');
  const syncBtn = $('#ed-sync');
  const syncLabel = $('#ed-sync-label');
  const sheet = $('#ed-sheet');
  const scrollEl = $('#ed-scroll');
  const countEl = $('#ed-count');
  const pageInfoEl = $('#ed-page-info');
  const savedInfoEl = $('#ed-saved-info');
  const findBar = $('#ed-find');
  const findQ = $('#find-q');
  const findR = $('#find-r');
  const findCount = $('#find-count');
  const aiPanelEl = $('#ed-ai');
  const themeBtn = $('#ed-theme');

  titleInput.value = currentTitle;

  /* ------------------------------ Éditeur Tiptap --------------------------- */
  const editor = new Editor({
    element: $('#ed-mount'),
    extensions: editorExtensions,
    content: doc.content && doc.content.type === 'doc' ? doc.content : { type: 'doc', content: [{ type: 'paragraph' }] },
    editable: true,
    autofocus: false,
    editorProps: {
      attributes: { spellcheck: 'true', lang: 'fr', 'aria-label': 'Zone d’écriture' }
    },
    onUpdate: () => {
      if (suppressChange || destroyed) return;
      if (handlers.onChange) handlers.onChange();
      updateCountsSoon();
      scheduleTocRefresh();
      scheduleFindRefresh();
    }
  });

  /* ------------------------------ Réglages visuels ------------------------- */
  function applySettings(next) {
    settings = normalizeSettingsClient(next);
    const m = settings.margins;
    sheet.style.setProperty('--mt', `${m.top}mm`);
    sheet.style.setProperty('--mr', `${m.right}mm`);
    sheet.style.setProperty('--mb', `${m.bottom}mm`);
    sheet.style.setProperty('--ml', `${m.left}mm`);
    sheet.style.setProperty('--doc-font', FONT_STACKS[settings.fontFamily] || FONT_STACKS.Satoshi);
    sheet.style.setProperty('--doc-size', `${settings.fontSize}pt`);
    sheet.style.setProperty('--doc-lh', String(settings.lineHeight));
    sheet.style.setProperty('--para-spacing', `${settings.paragraphSpacing}pt`);
    sheet.classList.toggle('is-landscape', settings.orientation === 'landscape');
    pageInfoEl.textContent = `A4 ${settings.orientation === 'landscape' ? 'paysage' : 'portrait'} · marges ${m.top}/${m.right}/${m.bottom}/${m.left} mm · ${settings.fontFamily} ${settings.fontSize} pt`;
  }
  applySettings(settings);

  /* ------------------------------ Compteurs -------------------------------- */
  function updateCounts() {
    if (editor.isDestroyed) return;
    const { words, chars } = countWordsOf(editor.state.doc);
    countEl.textContent = `${formatNumber(words)} mot${words > 1 ? 's' : ''} · ${formatNumber(chars)} caractère${chars > 1 ? 's' : ''}`;
  }
  function updateCountsSoon() {
    if (countsTimer) return;
    countsTimer = setTimeout(() => { countsTimer = null; updateCounts(); }, 220);
  }
  updateCounts();

  /* ------------------------------ Sommaire auto ---------------------------- */
  function scheduleTocRefresh() {
    if (tocTimer) clearTimeout(tocTimer);
    tocTimer = setTimeout(() => {
      tocTimer = null;
      if (destroyed || editor.isDestroyed) return;
      try { refreshTocs(editor); } catch { /* le sommaire sera recalculé à la prochaine frappe */ }
    }, 420);
  }

  /* ------------------------------ Recherche -------------------------------- */
  function selectMatch(match) {
    editor.chain().focus().setTextSelection({ from: match.from, to: match.to }).scrollIntoView().run();
  }

  function computeMatches({ keepIndex = false } = {}) {
    const previousFrom = keepIndex && find.index >= 0 && find.matches[find.index] ? find.matches[find.index].from : null;
    find.matches = findMatches(editor.state.doc, find.query);
    if (previousFrom !== null) {
      const same = find.matches.findIndex((m) => m.from === previousFrom);
      find.index = same >= 0 ? same : Math.min(find.index, find.matches.length - 1);
    } else if (find.index >= find.matches.length) {
      find.index = find.matches.length - 1;
    }
    renderFindCount();
  }

  function renderFindCount() {
    const total = find.matches.length;
    if (!find.query.trim()) findCount.textContent = 'Saisissez un texte';
    else if (!total) findCount.textContent = 'Aucun résultat';
    else findCount.textContent = `${find.index >= 0 ? find.index + 1 : '–'} / ${total}`;
  }

  function scheduleFindRefresh() {
    if (!find.open) return;
    if (findTimer) clearTimeout(findTimer);
    findTimer = setTimeout(() => { findTimer = null; if (find.open && !destroyed) computeMatches({ keepIndex: true }); }, 260);
  }

  function openFind() {
    find.open = true;
    findBar.hidden = false;
    const { from, to, empty } = editor.state.selection;
    if (!empty) {
      const selected = editor.state.doc.textBetween(from, to, ' ');
      if (selected && !selected.includes('\n') && selected.length <= 80) findQ.value = selected;
    }
    find.query = findQ.value;
    computeMatches();
    findQ.focus();
    findQ.select();
  }

  function closeFind() {
    if (!find.open) return;
    find.open = false;
    findBar.hidden = true;
    find.index = -1;
    editor.commands.focus();
  }

  function gotoMatch(step) {
    if (!find.query.trim()) return;
    computeMatches({ keepIndex: true });
    if (!find.matches.length) { toast('Aucun résultat pour cette recherche.'); return; }
    if (find.index < 0) find.index = step > 0 ? 0 : find.matches.length - 1;
    else find.index = (find.index + step + find.matches.length) % find.matches.length;
    renderFindCount();
    selectMatch(find.matches[find.index]);
  }

  function replaceCurrent() {
    computeMatches({ keepIndex: true });
    if (!find.matches.length) { toast('Aucun résultat à remplacer.'); return; }
    if (find.index < 0) gotoMatch(1);
    const match = find.matches[find.index];
    if (!match) return;
    const replacement = findR.value;
    editor.chain().focus().insertContentAt({ from: match.from, to: match.to }, replacement).run();
    find.index = Math.min(find.index, Math.max(0, find.matches.length - 2));
    computeMatches({ keepIndex: false });
    if (find.matches.length) {
      const next = find.matches[Math.min(find.index, find.matches.length - 1)];
      find.index = Math.min(find.index, find.matches.length - 1);
      renderFindCount();
      if (next && next.from >= match.from) selectMatch(next);
    }
  }

  function replaceAll() {
    computeMatches({ keepIndex: true });
    const total = find.matches.length;
    if (!total) { toast('Aucun résultat à remplacer.'); return; }
    const replacement = findR.value;
    const tr = editor.state.tr;
    const ordered = [...find.matches].sort((a, b) => b.from - a.from);
    let lastFrom = 0;
    for (const match of ordered) {
      if (match.from === lastFrom) continue;
      tr.insertText(replacement, match.from, match.to);
      lastFrom = match.from;
    }
    tr.setMeta('addToHistory', true);
    editor.view.dispatch(tr);
    editor.commands.focus();
    find.index = -1;
    computeMatches();
    toast(`${formatNumber(total)} remplacement${total > 1 ? 's' : ''} effectué${total > 1 ? 's' : ''}.`);
  }

  findQ.addEventListener('input', () => { find.query = findQ.value; find.index = -1; computeMatches(); });
  findQ.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); gotoMatch(event.shiftKey ? -1 : 1); }
    else if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
  });
  findR.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); replaceCurrent(); }
    else if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
  });
  $('#find-prev').addEventListener('click', () => { gotoMatch(-1); });
  $('#find-next').addEventListener('click', () => { gotoMatch(1); });
  $('#find-replace').addEventListener('click', () => { replaceCurrent(); });
  $('#find-replace-all').addEventListener('click', () => { replaceAll(); });
  $('#find-close').addEventListener('click', () => { closeFind(); });

  /* ------------------------------ Barre d'outils --------------------------- */
  const toolbar = initToolbar($('#ed-toolbar'), editor, {
    onLink: () => openLinkModal(),
    onImage: () => chooseImage(),
    onFind: () => openFind(),
    onAi: () => toggleAi(),
    isAiOpen: () => aiOpen,
    onTocInserted: () => toast('Sommaire inséré : il se met à jour automatiquement avec vos titres.')
  });

  /* ------------------------------ Lien ------------------------------------- */
  function openLinkModal() {
    const previous = editor.getAttributes('link').href || '';
    const { from, to, empty } = editor.state.selection;
    const selectedText = empty ? '' : editor.state.doc.textBetween(from, to, ' ');
    const textInput = el('input', { class: 'input', id: 'link-text', type: 'text', maxlength: '300', value: selectedText, placeholder: 'Texte à afficher', disabled: !empty, 'data-autofocus': empty ? '' : null });
    const urlInput = el('input', { class: 'input', id: 'link-url', type: 'url', maxlength: '2000', value: previous, placeholder: 'https://exemple.fr', 'data-autofocus': empty ? null : '' });
    const errorEl = el('p', { class: 'field-error', hidden: true, role: 'alert' });
    const apply = () => {
      let href = urlInput.value.trim();
      if (!href) { errorEl.textContent = 'Indiquez une adresse (http, https ou mailto).'; errorEl.hidden = false; return; }
      if (!/^(https?:\/\/|mailto:)/i.test(href)) {
        if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(href)) href = `https://${href}`;
        else { errorEl.textContent = 'Adresse non autorisée : utilisez http://, https:// ou mailto:.'; errorEl.hidden = false; return; }
      }
      if (/[\s<>"']/.test(href)) { errorEl.textContent = 'L’adresse contient des caractères non autorisés.'; errorEl.hidden = false; return; }
      if (empty) {
        const label = textInput.value.trim();
        if (!label) { errorEl.textContent = 'Saisissez le texte du lien.'; errorEl.hidden = false; return; }
        modal.close();
        editor.chain().focus().insertContent({ type: 'text', text: label, marks: [{ type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow' } }] }).unsetMark('link').run();
      } else {
        modal.close();
        editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
      }
      toolbar.refresh();
    };
    const footer = [];
    if (previous) footer.push(el('button', { class: 'btn btn-danger', type: 'button', text: 'Supprimer le lien', onclick: () => { modal.close(); editor.chain().focus().extendMarkRange('link').unsetLink().run(); toolbar.refresh(); } }));
    footer.push(el('span', { class: 'spacer' }), el('button', { class: 'btn', type: 'button', text: 'Annuler', onclick: () => document.querySelector('.modal-backdrop .icon-btn')?.click() }), el('button', { class: 'btn btn-primary', type: 'button', text: previous ? 'Modifier le lien' : 'Insérer le lien', onclick: apply }));
    const modal = openModal({
      title: previous ? 'Modifier le lien' : 'Insérer un lien',
      body: el('div', {},
        el('p', { class: 'modal-wide-copy', text: empty ? 'Le texte saisi sera inséré au curseur sous forme de lien.' : 'Le lien s’applique au texte sélectionné. Seules les adresses http, https et mailto sont acceptées.' }),
        el('div', { class: 'field' }, el('label', { for: 'link-text', text: 'Texte affiché' }), textInput),
        el('div', { class: 'field' }, el('label', { for: 'link-url', text: 'Adresse (URL)' }), urlInput, errorEl)
      ),
      footer
    });
    urlInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); apply(); } });
    textInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); urlInput.focus(); } });
  }

  /* ------------------------------ Image ------------------------------------ */
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  async function chooseImage() {
    let picked;
    try {
      picked = await pickFile([{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }], 'image/png,image/jpeg,image/webp,image/gif');
    } catch (error) {
      toast(`Sélection d’image impossible : ${error.message || 'erreur inconnue'}`, 'error');
      return;
    }
    if (!picked) return;
    if (picked.error) { toast(picked.error, 'error'); return; }
    if (picked.bytes.length > 2_500_000) { toast('Image trop volumineuse (2,5 Mo maximum). Choisissez une image plus légère.', 'error'); return; }
    const ext = (String(picked.name || '').split('.').pop() || '').toLowerCase();
    const mime = IMAGE_MIME[ext];
    if (!mime) { toast('Format d’image non pris en charge (PNG, JPEG, WebP ou GIF uniquement).', 'error'); return; }
    const src = `data:${mime};base64,${bytesToBase64(picked.bytes)}`;
    try {
      await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('illisible'));
        img.src = src;
      });
    } catch {
      toast('Cette image n’a pas pu être lue. Le fichier est peut-être endommagé ou ne correspond pas à son extension.', 'error');
      return;
    }
    const alt = String(picked.name || 'Image').replace(/\.[^.]+$/, '').slice(0, 120);
    editor.chain().focus().setImage({ src, alt }).run();
    toast('Image insérée. Elle sera conservée dans le document et exportée en DOCX (sauf WebP).');
  }

  /* ------------------------------ Mise en page ----------------------------- */
  function openSettingsModal() {
    const original = normalizeSettingsClient(settings);
    let draft = JSON.parse(JSON.stringify(original));
    let applied = false;
    const errorEl = el('p', { class: 'field-error', hidden: true, role: 'alert' });
    const bindings = [];
    const readPath = (path) => path.split('.').reduce((o, k) => o?.[k], draft);
    const bind = (control, path, { numeric = false, min = -Infinity, max = Infinity } = {}) => {
      bindings.push({ control, path, numeric, min, max });
      control.addEventListener('input', () => {
        errorEl.hidden = true;
        if (control.type === 'checkbox') setNested(draft, path, control.checked);
        else if (numeric) {
          const raw = control.value.trim() === '' ? NaN : Number.parseFloat(control.value);
          if (!Number.isFinite(raw)) { draft._invalid = true; return; }
          delete draft._invalid;
          setNested(draft, path, Math.min(max, Math.max(min, raw)));
        } else setNested(draft, path, control.value);
        applySettings(pruneDraft(draft));
        syncDisabled();
      });
    };
    const pruneDraft = (value) => {
      const copy = { ...value };
      delete copy._invalid;
      return copy;
    };
    const makeSelect = (id, options, path) => {
      const select = el('select', { class: 'select', id });
      for (const [value, label] of options) select.appendChild(el('option', { value, text: label }));
      bind(select, path);
      return select;
    };
    const makeNumber = (id, path, min, max, step = 1) => {
      const input = el('input', { class: 'input', id, type: 'number', min: String(min), max: String(max), step: String(step), inputmode: 'decimal' });
      bind(input, path, { numeric: true, min, max });
      return input;
    };
    const makeText = (id, path, maxlength, placeholder) => {
      const input = el('input', { class: 'input', id, type: 'text', maxlength: String(maxlength), placeholder });
      bind(input, path);
      return input;
    };

    const orientationSel = makeSelect('set-orientation', [['portrait', 'Portrait (A4 — 210 × 297 mm)'], ['landscape', 'Paysage (A4 — 297 × 210 mm)']], 'orientation');
    const fontSel = makeSelect('set-font', [['Satoshi', 'Satoshi (Elen)'], ['Georgia', 'Georgia'], ['Times New Roman', 'Times New Roman'], ['Arial', 'Arial'], ['Courier New', 'Courier New']], 'fontFamily');
    const sizeInput = makeNumber('set-size', 'fontSize', 8, 36, 0.5);
    const lhInput = makeNumber('set-lh', 'lineHeight', 1, 3, 0.05);
    const psInput = makeNumber('set-ps', 'paragraphSpacing', 0, 36, 1);
    const mt = makeNumber('set-mt', 'margins.top', 5, 60, 1);
    const mr = makeNumber('set-mr', 'margins.right', 5, 60, 1);
    const mb = makeNumber('set-mb', 'margins.bottom', 5, 60, 1);
    const ml = makeNumber('set-ml', 'margins.left', 5, 60, 1);

    const headerCheck = el('input', { id: 'set-header-on', type: 'checkbox' });
    bind(headerCheck, 'header.enabled');
    const headerText = makeText('set-header-text', 'header.text', 200, 'Ex. : Rapport annuel 2026');
    const footerCheck = el('input', { id: 'set-footer-on', type: 'checkbox' });
    bind(footerCheck, 'footer.enabled');
    const footerText = makeText('set-footer-text', 'footer.text', 200, 'Ex. : Elen Docs — confidentiel');
    const pageNumCheck = el('input', { id: 'set-footer-num', type: 'checkbox' });
    bind(pageNumCheck, 'footer.pageNumbers');

    function syncDisabled() {
      headerText.disabled = !draft.header.enabled;
      footerText.disabled = !draft.footer.enabled;
      pageNumCheck.disabled = !draft.footer.enabled || (!draft.footer.text.trim() && draft.footer.pageNumbers === false);
      if (!draft.footer.enabled) { /* rien de plus */ }
    }
    function syncControls() {
      for (const { control, path } of bindings) {
        const value = readPath(path);
        if (control.type === 'checkbox') control.checked = Boolean(value);
        else control.value = value;
      }
      syncDisabled();
    }

    const field = (label, control, forId, hint) => el('div', { class: 'field' }, el('label', { for: forId, text: label }), control, hint ? el('p', { class: 'field-hint', text: hint }) : null);

    const body = el('div', {},
      el('h3', { class: 'form-section-title', text: 'Page' }),
      el('div', { class: 'form-grid' },
        el('div', { class: 'field span-2' }, el('label', { for: 'set-orientation', text: 'Orientation' }), orientationSel),
        field('Marge haute (mm)', mt, 'set-mt', 'Entre 5 et 60 mm'),
        field('Marge basse (mm)', mb, 'set-mb'),
        field('Marge gauche (mm)', ml, 'set-ml'),
        field('Marge droite (mm)', mr, 'set-mr')
      ),
      el('h3', { class: 'form-section-title', text: 'Texte du document' }),
      el('div', { class: 'form-grid' },
        el('div', { class: 'field' }, el('label', { for: 'set-font', text: 'Police par défaut' }), fontSel),
        field('Taille par défaut (pt)', sizeInput, 'set-size', 'Entre 8 et 36 pt'),
        field('Interligne', lhInput, 'set-lh', 'Entre 1 et 3 (1,5 conseillé)'),
        field('Espace après paragraphe (pt)', psInput, 'set-ps', 'Entre 0 et 36 pt')
      ),
      el('h3', { class: 'form-section-title', text: 'En-tête' }),
      el('div', { class: 'field' }, el('label', { class: 'check-row', for: 'set-header-on' }, headerCheck, 'Afficher un en-tête centré en haut de chaque page'), headerText),
      el('h3', { class: 'form-section-title', text: 'Pied de page' }),
      el('div', { class: 'field' }, el('label', { class: 'check-row', for: 'set-footer-on' }, footerCheck, 'Afficher un pied de page'), footerText, el('label', { class: 'check-row', for: 'set-footer-num' }, pageNumCheck, 'Numéroter les pages (« Page X sur Y »)')),
      el('p', { class: 'field-hint', text: 'Ces réglages s’appliquent à l’aperçu, au PDF imprimé, au DOCX exporté et sont conservés avec le document. L’en-tête et le pied de page ne s’affichent pas dans la feuille d’écriture pour rester lisibles.' }),
      errorEl
    );

    const modal = openModal({
      title: 'Mise en page',
      body,
      footer: [
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Valeurs par défaut', onclick: () => { draft = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)); syncControls(); applySettings(draft); errorEl.hidden = true; } }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn', type: 'button', text: 'Annuler', onclick: () => { applied = true; applySettings(original); modal.close(); } }),
        el('button', { class: 'btn btn-primary', type: 'button', text: 'Appliquer', onclick: () => {
          if (draft._invalid) { errorEl.textContent = 'Une valeur numérique est vide ou invalide. Corrigez-la avant d’appliquer.'; errorEl.hidden = false; return; }
          const normalized = normalizeSettingsClient(draft);
          applied = true;
          applySettings(normalized);
          modal.close();
          if (handlers.onSettingsChange) handlers.onSettingsChange(normalized);
          toast('Mise en page appliquée.');
        } })
      ],
      // Fermeture par Échap, croix ou clic extérieur : on restaure les réglages d'origine.
      onClose: () => { if (!applied) applySettings(original); }
    });
    syncControls();
  }

  /* ------------------------------ Historique ------------------------------- */
  function versionPreviewModal(versionData) {
    const html = generateHTML(versionData.content, editorExtensions);
    const preview = el('div', { class: 'ai-preview', style: 'max-height:none;flex:1;border:1px solid var(--line);border-radius:10px;font-size:14px', html });
    for (const p of preview.querySelectorAll('p')) p.style.margin = '0 0 8px';
    const body = el('div', { style: 'display:flex;flex-direction:column;gap:10px;height:100%' },
      el('p', { class: 'modal-wide-copy', style: 'margin:0;font-size:13px', text: `Version ${versionData.version} · ${versionData.title || 'Document sans titre'} · enregistrée le ${formatDate(versionData.savedAt)} — lecture seule.` }),
      preview
    );
    const modal = openModal({
      title: 'Aperçu d’une version',
      size: 'modal-lg',
      body,
      footer: [
        el('button', { class: 'btn', type: 'button', text: 'Retour à l’historique', onclick: () => { modal.close(); openHistoryModal(); } }),
        el('button', { class: 'btn btn-primary', type: 'button', text: 'Restaurer cette version', onclick: () => { modal.close(); restoreVersion(versionData); } })
      ]
    });
  }

  async function restoreVersion(versionData) {
    const ok = await confirmDialog({
      title: `Restaurer la version ${versionData.version} ?`,
      message: 'Le contenu actuel sera remplacé par cette version (titre, contenu et mise en page). La version actuelle reste dans l’historique et l’opération est annulable avec Ctrl+Z avant l’enregistrement.',
      confirmLabel: 'Restaurer'
    });
    if (!ok) return;
    if (handlers.onRestore) handlers.onRestore({ title: versionData.title, content: versionData.content, settings: versionData.settings, fromVersion: versionData.version });
  }

  async function openHistoryModal() {
    const body = el('div', {},
      el('p', { class: 'modal-wide-copy', text: 'Chaque synchronisation conserve la version précédente (30 dernières versions). Prévisualisez ou restaurez une version ; restaurer crée une nouvelle version sans effacer l’historique.' }),
      el('div', { class: 'version-list', id: 'version-list' }, el('p', { class: 'field-hint', text: 'Chargement de l’historique…' }))
    );
    const modal = openModal({ title: 'Historique des versions', body, footer: [el('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => modal.close() })] });
    const list = body.querySelector('#version-list');
    const openVersion = async (version, preview) => {
      try {
        const full = await api.getVersion(doc.id, version.version);
        if (!modal.dialog.isConnected) return;
        modal.close();
        if (preview) versionPreviewModal(full.version);
        else restoreVersion(full.version);
      } catch (error) {
        toast(error.message || 'Version indisponible.', 'error');
      }
    };
    try {
      const data = await api.listVersions(doc.id);
      if (!modal.dialog.isConnected) return;
      clear(list);
      if (!data.versions || !data.versions.length) {
        list.appendChild(el('p', { class: 'field-hint', text: 'Aucune version antérieure pour l’instant : elle apparaîtra après le prochain enregistrement synchronisé.' }));
        return;
      }
      for (const version of data.versions) {
        const actions = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
          el('button', { class: 'btn btn-sm', type: 'button', text: 'Aperçu', onclick: () => openVersion(version, true) }),
          el('button', { class: 'btn btn-sm btn-soft', type: 'button', text: 'Restaurer', onclick: () => openVersion(version, false) })
        );
        list.appendChild(el('div', { class: 'version-item' },
          el('div', { class: 'version-item-info' },
            el('div', { class: 'version-item-title', text: `Version ${version.version}${version.restoredFrom ? ` · restaurée de la v${version.restoredFrom}` : ''} — ${version.title || 'Document sans titre'}` }),
            el('div', { class: 'version-item-meta', text: `${formatDate(version.createdAt)} · ${formatNumber(version.wordCount)} mots` })
          ),
          actions
        ));
      }
    } catch (error) {
      if (!modal.dialog.isConnected) return;
      clear(list);
      list.appendChild(el('p', { class: 'form-error', style: 'margin:0', text: error?.isNetwork ? 'Historique indisponible hors ligne. Reconnectez-vous pour consulter les versions.' : (error.message || 'Impossible de charger l’historique.') }));
    }
  }

  /* ------------------------------ Export / import -------------------------- */
  async function doExportDocx() {
    try {
      const title = handlers.getTitle ? handlers.getTitle() : titleInput.value;
      const { bytes, warnings } = await exportDocx(editor.getJSON(), title, settings);
      const result = await saveBytes(bytes, safeFilename(title, 'docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', [{ name: 'Document Word', extensions: ['docx'] }]);
      if (result.cancelled) return;
      if (warnings.length) warningListModal('Export DOCX terminé avec des avertissements', warnings, result.path);
      else toast(result.path ? `DOCX enregistré : ${result.path}` : 'Document exporté au format DOCX.');
    } catch (error) {
      toast(`Export DOCX impossible : ${error.message || 'erreur inconnue'}`, 'error');
    }
  }

  async function doExportTxt() {
    try {
      const title = handlers.getTitle ? handlers.getTitle() : titleInput.value;
      const result = await exportTxt(editor, title);
      if (result.cancelled) return;
      toast(result.path ? `Texte enregistré : ${result.path}` : 'Document exporté au format texte (.txt).');
    } catch (error) {
      toast(`Export texte impossible : ${error.message || 'erreur inconnue'}`, 'error');
    }
  }

  function openExportMenu() {
    const frag = document.createDocumentFragment();
    frag.appendChild(Object.assign(document.createElement('div'), { className: 'menu-label', textContent: 'Exporter' }));
    frag.appendChild(menuItem('download', 'Exporter en DOCX (Word)', () => { doExportDocx(); }, '.docx'));
    frag.appendChild(menuItem('file-text', 'Exporter en texte brut', () => { doExportTxt(); }, '.txt'));
    frag.appendChild(menuItem('printer', 'Aperçu et export PDF', () => openPrintPreview({ editor, title: currentTitle, settings }), 'A4'));
    frag.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
    frag.appendChild(menuItem('upload', 'Importer un fichier (DOCX, TXT)', () => { if (handlers.onImport) handlers.onImport(); }, 'nouveau document'));
    openPopover($('#ed-export'), frag, { align: 'right', label: 'Importer ou exporter' });
  }

  /* ------------------------------ En-tête ---------------------------------- */
  $('#ed-back').addEventListener('click', () => { if (handlers.onBack) handlers.onBack(); });
  $('#ed-settings').addEventListener('click', () => openSettingsModal());
  $('#ed-history').addEventListener('click', () => { openHistoryModal(); });
  $('#ed-export').addEventListener('click', () => openExportMenu());
  syncBtn.addEventListener('click', () => { if (handlers.onSyncClick) handlers.onSyncClick(); });
  themeBtn.addEventListener('click', () => { if (handlers.onToggleTheme) handlers.onToggleTheme(); });

  titleInput.addEventListener('input', () => {
    currentTitle = titleInput.value;
    if (handlers.onTitleChange) handlers.onTitleChange(titleInput.value);
  });
  titleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); titleInput.blur(); }
  });
  titleInput.addEventListener('blur', () => {
    const cleaned = titleInput.value.replace(/\s+/g, ' ').trim().slice(0, 160);
    currentTitle = cleaned || 'Document sans titre';
    if (titleInput.value !== currentTitle) {
      titleInput.value = currentTitle;
      if (handlers.onTitleChange) handlers.onTitleChange(currentTitle);
    }
  });

  /* ------------------------------ Assistant IA ----------------------------- */
  function toggleAi(force) {
    const next = typeof force === 'boolean' ? force : !aiOpen;
    if (next === aiOpen) return;
    aiOpen = next;
    aiPanelEl.hidden = !aiOpen;
    if (aiOpen && !aiApi) {
      aiApi = initAiPanel({
        container: aiPanelEl,
        editor,
        handlers: {
          onClose: () => toggleAi(false),
          onApplied: () => { toolbar.refresh(); },
          onUnauthorized: () => { if (handlers.onUnauthorized) handlers.onUnauthorized(); }
        }
      });
    } else if (aiOpen && aiApi) {
      aiApi.refreshContext();
    }
    toolbar.refresh();
  }

  /* ------------------------------ Raccourcis ------------------------------- */
  function onKeydown(event) {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (handlers.onSaveNow) handlers.onSaveNow();
    } else if (mod && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      openFind();
    } else if (event.key === 'Escape' && find.open && !document.querySelector('.modal-backdrop')) {
      // Échap ferme la recherche même quand le focus est revenu dans le document.
      event.preventDefault();
      closeFind();
    }
  }
  document.addEventListener('keydown', onKeydown);

  /* --------------------------- API de la vue ------------------------------- */
  function setSyncState(state) {
    if (destroyed) return;
    const labels = {
      saved: 'Synchronisé', saving: 'Enregistrement…', dirty: 'Modifié', conflict: 'Conflit à résoudre',
      offline: 'Hors ligne', local: 'Local uniquement', error: 'Erreur de synchro'
    };
    const titles = {
      saved: 'Document enregistré sur le serveur et dans le cache local.',
      saving: 'Enregistrement en cours sur le serveur…',
      dirty: 'Modifications enregistrées sur cet appareil ; synchronisation imminente.',
      conflict: 'Ce document a été modifié ailleurs. Cliquez pour choisir la version à conserver.',
      offline: 'Hors ligne : les modifications sont conservées sur cet appareil et seront synchronisées au retour de la connexion.',
      local: 'Document créé hors ligne : il sera envoyé au serveur dès que possible.',
      error: 'La synchronisation a échoué. Cliquez pour réessayer.'
    };
    syncBtn.dataset.state = state;
    syncLabel.textContent = labels[state] || state;
    syncBtn.title = titles[state] || '';
    syncBtn.setAttribute('aria-label', `${labels[state] || state} — ${titles[state] || ''}`);
  }

  function setSavedInfo(text) {
    savedInfoEl.textContent = text || '';
  }

  function setThemeIcon(isDark) {
    themeBtn.innerHTML = icon(isDark ? 'sun' : 'moon');
    themeBtn.setAttribute('aria-label', isDark ? 'Passer au thème clair' : 'Passer au thème sombre');
    themeBtn.title = isDark ? 'Thème clair' : 'Thème sombre';
  }

  /** Applique un contenu venu du serveur ou de l'historique sans déclencher de sauvegarde. */
  function setDocument({ title, content, settings: nextSettings }) {
    suppressChange = true;
    try {
      if (title !== undefined) { currentTitle = title || 'Document sans titre'; titleInput.value = currentTitle; }
      if (nextSettings !== undefined) applySettings(nextSettings);
      if (content !== undefined) {
        editor.commands.setContent(content, false);
        try { editor.commands.setTextSelection(1); } catch { /* position initiale indisponible */ }
        scrollEl.scrollTop = 0;
      }
    } finally {
      suppressChange = false;
    }
    updateCounts();
    toolbar.refresh();
    if (find.open) computeMatches({ keepIndex: false });
  }

  /** Met à jour le titre affiché (renommage depuis la liste, par exemple). */
  function setTitle(title) {
    currentTitle = title || 'Document sans titre';
    if (document.activeElement !== titleInput) titleInput.value = currentTitle;
  }

  return {
    editor,
    setSyncState,
    setSavedInfo,
    setThemeIcon,
    setDocument,
    setTitle,
    toggleAi,
    openFind,
    openHistoryModal,
    applySettings: (next) => applySettings(next),
    getContent: () => editor.getJSON(),
    getSettings: () => normalizeSettingsClient(settings),
    getTitle: () => (titleInput.value.replace(/\s+/g, ' ').trim() || 'Document sans titre'),
    focus: () => { if (!editor.isDestroyed) editor.commands.focus(); },
    refreshToolbar: () => toolbar.refresh(),
    destroy() {
      destroyed = true;
      document.removeEventListener('keydown', onKeydown);
      if (countsTimer) clearTimeout(countsTimer);
      if (tocTimer) clearTimeout(tocTimer);
      if (findTimer) clearTimeout(findTimer);
      closePopover();
      if (aiApi) { try { aiApi.destroy(); } catch { /* ignore */ } aiApi = null; }
      try { editor.destroy(); } catch { /* ignore */ }
      mount.innerHTML = '';
    }
  };
}

export { api as documentsApi };
