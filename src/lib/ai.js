/* Panneau « Assistant IA » : construit les requêtes à partir de la sélection,
   du document (après autorisation explicite) ou d'une demande, affiche la
   proposition et ne l'applique qu'après validation (remplacer / insérer / refuser). */
import { generateJSON, generateHTML } from '@tiptap/core';
import { api, ApiError } from './api.js';
import { editorExtensions, collectHeadings } from '../editor/extensions.js';
import { el, icon, clear, toast, confirmDialog, openModal } from './ui.js';

const GROUPS = [
  ['redaction', 'Rédaction'],
  ['comprehension', 'Compréhension du texte'],
  ['generation', 'Génération de documents']
];
const PLAIN_FIELDS = { tone: 'tone', targetLanguage: 'targetLanguage', audience: 'audience', question: 'question' };

const escHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function zestArt() {
  return `<svg viewBox="0 0 120 150" width="84" height="104" aria-hidden="true" focusable="false">
    <rect width="120" height="150" rx="14" fill="#FFD23F"/>
    <path d="M28 40 L62 28 L70 70 L36 82 Z" fill="#F4F7F3" stroke="#1B1C1A" stroke-width="1.2"/>
    <path d="M29 47 L44 42 L48 58 L32 62 Z" fill="#7BC8A4"/>
    <path d="M52 40 L65 36 L63 50 L50 54 Z" fill="#4A8FD1"/>
    <circle cx="58" cy="50" r="2.6" fill="#E0412B"/>
    <path d="M52 56 C58 60 66 60 72 56" fill="none" stroke="#1B1C1A" stroke-width="0" />
    <path d="M70 92 L83 98 L80 108 L66 102 Z" fill="#FFFFFF"/>
    <path d="M46 84 L70 84 L76 130 L56 134 L48 118 Z" fill="#2563C9"/>
    <path d="M56 104 L70 104 L72 120 L58 122 Z" fill="#FFFFFF" opacity="0"/>
    <path d="M48 98 L70 96 L72 110 L50 112 Z" fill="#FFFFFF"/>
    <path d="M38 96 L56 96 L56 126 L38 126 Z" fill="#E0412B"/>
    <rect x="41" y="102" width="12" height="4" rx="2" fill="#7A2412"/>
    <path d="M46 68 L62 66 L68 86 L58 90 L44 88 Z" fill="#FFFFFF"/>
    <path d="M40 78 L48 72 L52 84 L42 90 Z" fill="#FFFFFF"/>
    <circle cx="70" cy="52" r="10" fill="#F2B38C"/>
    <path d="M59 47 C59 36 76 33 81 42 C84 48 82 54 80 60 L77 52 C74 55 66 58 62 56 Z" fill="#1B2A4A"/>
    <path d="M47 46 C44 34 64 22 82 30 L88 42 L80 36 C70 28 56 34 52 48 Z" fill="#1B2A4A"/>
    <path d="M57 39 L84 39 L84 33 Q70 24 57 33 Z" fill="#E0412B"/>
    <path d="M55 38 L86 38 L88 42 L53 42 Z" fill="#E0412B"/>
    <circle cx="75" cy="52" r="1.6" fill="#1B1C1A"/>
    <path d="M73 58 Q76 61 79 58" fill="none" stroke="#7A2412" stroke-width="1.4" stroke-linecap="round"/>
    <rect x="76" y="92" width="28" height="36" rx="5" fill="#E0412B"/>
    <rect x="80" y="104" width="2" height="16" rx="1" fill="#7A2412"/>
    <rect x="90" y="132" width="5" height="12" rx="2" fill="#1B1C1A"/>
    <rect x="98" y="122" width="8" height="8" rx="2" fill="#1B1C1A"/>
    <path d="M66 110 L92 118" stroke="#E0412B" stroke-width="0"/>
    <rect x="60" y="126" width="16" height="10" rx="3" fill="#FFFFFF"/>
    <rect x="54" y="132" width="18" height="6" rx="2" fill="#FFFFFF"/>
  </svg>`;
}

export function plainToJson(text) {
  const blocks = String(text ?? '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  const content = blocks.slice(0, 2000).map((block) => {
    const inline = [];
    block.split('\n').forEach((line, index) => {
      if (index) inline.push({ type: 'hardBreak' });
      if (line) inline.push({ type: 'text', text: line });
    });
    return inline.length ? { type: 'paragraph', content: inline } : { type: 'paragraph' };
  });
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

function inlineToHtml(content) {
  const parts = [];
  // `node.content` est un Fragment ProseMirror (non itérable) : on parcourt ses enfants.
  const children = Array.isArray(content) ? content : (content?.content || []);
  for (const child of children) {
    // Enfants ProseMirror : `type` est un objet NodeType (on lit son nom) ; en JSON ce serait une chaîne.
    const typeName = typeof child.type === 'string' ? child.type : child.type?.name;
    if (typeName === 'hardBreak') { parts.push('<br>'); continue; }
    if (typeName !== 'text') continue;
    let html = escHtml(child.text || '');
    const marks = Object.fromEntries((child.marks || []).map((mark) => [mark.type, mark.attrs || {}]));
    if (marks.underline) html = `<u>${html}</u>`;
    if (marks.strike) html = `<s>${html}</s>`;
    if (marks.italic) html = `<em>${html}</em>`;
    if (marks.bold) html = `<strong>${html}</strong>`;
    if (marks.link?.href && /^(https?:\/\/|mailto:)/i.test(marks.link.href)) html = `<a href="${escHtml(marks.link.href)}">${html}</a>`;
    parts.push(html);
  }
  return parts.join('');
}

/** Analyse un fragment HTML en ligne (balises autorisées), en nettoyant les liens. */
function parseInlineHtml(editor, html) {
  const dom = new DOMParser().parseFromString(`<!doctype html><html><body><p id="elen-seg">${html}</p></body></html>`, 'text/html');
  const paragraph = dom.getElementById('elen-seg');
  if (!paragraph) return [];
  for (const anchor of [...paragraph.querySelectorAll('a')]) {
    const href = anchor.getAttribute('href') || '';
    if (!/^(https?:\/\/|mailto:)/i.test(href)) {
      anchor.replaceWith(...anchor.childNodes);
    } else {
      anchor.setAttribute('href', href);
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer nofollow');
    }
    for (const attr of [...anchor.attributes]) if (!['href', 'target', 'rel'].includes(attr.name)) anchor.removeAttribute(attr.name);
  }
  for (const node of paragraph.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) if (node.tagName !== 'A') node.removeAttribute(attr.name);
  }
  const json = generateJSON(paragraph.innerHTML, editorExtensions);
  const first = json.content && json.content[0];
  return first && Array.isArray(first.content) ? first.content : [];
}

function sanitizeGeneratedDom(html) {
  const allowed = new Set(['H2', 'H3', 'P', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'BLOCKQUOTE', 'BR']);
  const dom = new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html');
  const clean = (parent) => {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) continue;
      if (node.nodeType !== Node.ELEMENT_NODE) { node.remove(); continue; }
      const tag = node.tagName;
      if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE'].includes(tag)) { node.remove(); continue; }
      clean(node);
      if (!allowed.has(tag)) { node.replaceWith(...node.childNodes); continue; }
      for (const attr of [...node.attributes]) node.removeAttribute(attr.name);
    }
  };
  clean(dom.body);
  return dom.body;
}

/** Convertit le HTML généré en JSON ProseMirror sûr + HTML de prévisualisation. */
function parseGeneratedHtml(editor, html) {
  const body = sanitizeGeneratedDom(html);
  const json = generateJSON(body.innerHTML, editorExtensions);
  const allowedTop = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'blockquote']);
  const content = (json.content || []).filter((node) => allowedTop.has(node.type));
  const finalJson = { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
  const previewHtml = generateHTML(finalJson, editorExtensions);
  return { content: finalJson.content, previewHtml };
}

/** Collecte les paragraphes/titres complets (pour la traduction) avec positions et HTML en ligne. */
export function collectSegments(editor, scope) {
  const { state } = editor;
  const doc = state.doc;
  let from = 0;
  let to = doc.content.size;
  if (scope === 'selection') {
    if (state.selection.empty) return { error: 'Sélectionnez d’abord le texte à traduire dans le document.' };
    from = state.selection.from;
    to = state.selection.to;
  }
  const segments = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return;
    const start = pos + 1;
    const end = pos + node.nodeSize - 1;
    if (end <= from || start >= to) return;
    if (!node.textContent.trim()) return;
    const html = inlineToHtml(node.content);
    if (!html.replace(/<br>/g, '').trim()) return;
    segments.push({ pos, size: node.nodeSize, html, text: node.textContent });
  });
  if (!segments.length) return { error: 'Aucun texte à traduire dans cette zone.' };
  if (scope === 'selection') {
    const selText = doc.textBetween(from, to, '\n');
    const covered = segments.map((s) => s.text).join(' ');
    if (selText.trim() && !covered.includes(selText.trim().slice(0, 40))) {
      // La sélection est incluse dans les paragraphes complets : rien à signaler de plus.
    }
  }
  return { segments, from, to };
}

function applyTranslatedSegments(editor, pending, newSegments) {
  const { state } = editor;
  const tr = state.tr;
  const plan = [];
  for (let i = 0; i < pending.length; i += 1) {
    const seg = pending[i];
    const node = state.doc.nodeAt(seg.pos);
    if (!node || !['paragraph', 'heading'].includes(node.type.name) || node.nodeSize !== seg.size || node.textContent !== seg.text) {
      return 'Le document a été modifié depuis la proposition. Relancez la traduction.';
    }
    const inline = parseInlineHtml(editor, newSegments[i] || '');
    plan.push({ seg, inline });
  }
  plan.sort((a, b) => b.seg.pos - a.seg.pos);
  for (const { seg, inline } of plan) {
    const nodes = inline.map((nodeJson) => editor.schema.nodeFromJSON(nodeJson));
    const from = seg.pos + 1;
    const to = seg.pos + seg.size - 1;
    if (nodes.length) tr.replaceWith(from, to, nodes);
    else tr.delete(from, to);
  }
  editor.view.dispatch(tr);
  return null;
}

/* ============================== Panneau ================================== */
export function initAiPanel({ container, editor, handlers = {} }) {
  const state = {
    actions: [],
    choices: { tones: {}, languages: {} },
    configured: false,
    reason: '',
    limits: { maxContextChars: 48000, dailyLimit: 40 },
    provider: null,
    model: null,
    actionId: '',
    scope: null,
    fields: { tone: 'neutre', targetLanguage: 'en', audience: '', question: '', brief: '' },
    docAuthorized: false,
    busy: false,
    pending: null,
    loadingActions: true,
    actionsError: null
  };

  const head = el('div', { class: 'ai-head' },
    el('div', {}, el('h2', { text: 'Assistant IA' }), el('p', { text: 'Des propositions à relire — rien n’est modifié sans votre validation.' })),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fermer l’assistant IA', html: icon('x'), onclick: () => handlers.onClose && handlers.onClose() })
  );
  const actionSelect = el('select', { class: 'select', id: 'ai-action', 'aria-label': 'Action de l’assistant' });
  const scopeWrap = el('div', { class: 'ai-scope', role: 'radiogroup', 'aria-label': 'Portée du texte envoyé' });
  const contextInfo = el('div', { class: 'ai-context-info' });
  const fieldsWrap = el('div', { class: 'ai-fields' });
  const confirmWrap = el('div', { class: 'ai-confirm', hidden: true });
  const runBtn = el('button', { class: 'btn btn-primary btn-block ai-run', type: 'button', html: `${icon('sparkles')}<span>Proposer</span>` });
  const notice = el('div', { hidden: true });
  const statusEl = el('div', { hidden: true });
  const resultEl = el('div', { hidden: true });
  const hint = el('p', { class: 'ai-hint', text: 'Les propositions sont générées par un modèle de langage : relisez-les avant de les accepter. Aucune clé API n’est exposée dans l’application ; seules les portions de texte nécessaires sont envoyées.' });
  const providerNote = el('p', { class: 'ai-provider-note' });
  const helper = el('div', { class: 'ai-helper' }, el('div', { class: 'ai-helper-art', html: zestArt() }), el('div', { class: 'ai-helper-text' }, el('strong', { text: 'Aide à la rédaction' }), el('span', { text: 'Je peux reformuler, résumer ou structurer votre texte. Vous relisez et validez chaque proposition.' })));
  const scroll = el('div', { class: 'ai-scroll' }, helper, actionSelect, scopeWrap, contextInfo, fieldsWrap, confirmWrap, runBtn, notice, statusEl, resultEl, hint, providerNote);

  clear(container);
  container.appendChild(head);
  container.appendChild(scroll);

  const currentDef = () => state.actions.find((action) => action.id === state.actionId) || null;

  /* ------------------------------ Contexte -------------------------------- */
  const docText = () => editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n\n');
  const headingsText = () => collectHeadings(editor.state.doc).map((h) => `${'#'.repeat(h.level)} ${h.text}`).join('\n');
  const selectionText = () => {
    const { from, to, empty } = editor.state.selection;
    return empty ? '' : editor.state.doc.textBetween(from, to, '\n\n');
  };
  const hasSelection = () => !editor.state.selection.empty;

  const availableScopes = (def) => {
    if (!def) return [];
    if (def.scopes.includes('headings')) return [{ value: 'headings', label: 'Titres du document' }];
    if (def.scopes.includes('none')) {
      const list = [{ value: 'none', label: 'Demande seule' }];
      if (def.scopes.includes('selection')) list.push({ value: 'selection', label: 'Sélection' });
      return list;
    }
    return def.scopes.map((value) => ({ value, label: value === 'selection' ? 'Sélection' : 'Document entier' }));
  };

  const scopeAvailable = (value) => {
    if (value === 'selection') return hasSelection();
    if (value === 'document' || value === 'headings') return docText().trim().length > 0;
    return true;
  };

  const textForScope = (scope) => {
    if (scope === 'selection') return selectionText();
    if (scope === 'document') return docText();
    if (scope === 'headings') return headingsText();
    return '';
  };

  const pickDefaultScope = (def) => {
    const allowed = availableScopes(def).map((s) => s.value);
    if (allowed.includes('selection') && hasSelection()) return 'selection';
    if (allowed.includes('document')) return 'document';
    if (allowed.includes('headings')) return 'headings';
    if (allowed.includes('none')) return 'none';
    return allowed[0] || 'none';
  };

  function refreshContext() {
    const def = currentDef();
    if (!def) return;
    const allowed = availableScopes(def);
    if (!allowed.some((s) => s.value === state.scope)) state.scope = pickDefaultScope(def);
    // Boutons de portée
    clear(scopeWrap);
    if (allowed.length <= 1) {
      scopeWrap.hidden = true;
    } else {
      scopeWrap.hidden = false;
      for (const option of allowed) {
        const disabled = !scopeAvailable(option.value);
        const id = `ai-scope-${option.value}`;
        const input = el('input', { type: 'radio', name: 'ai-scope', id, value: option.value, checked: state.scope === option.value, disabled });
        input.addEventListener('change', () => {
          state.scope = option.value;
          state.pending = null;
          state.docAuthorized = option.value !== 'document' ? state.docAuthorized : state.docAuthorized;
          hideResult();
          hideConfirm();
          refreshContext();
        });
        scopeWrap.appendChild(el('label', { for: id, title: disabled ? (option.value === 'selection' ? 'Sélectionnez du texte dans le document' : 'Le document est vide') : '' }, input, option.label));
      }
    }
    // Info contexte
    clear(contextInfo);
    const scope = state.scope;
    const text = textForScope(scope);
    let label = '';
    if (scope === 'selection') label = `Sélection · ${text.length.toLocaleString('fr-FR')} caractères`;
    else if (scope === 'document') label = `Document entier · ${text.length.toLocaleString('fr-FR')} caractères`;
    else if (scope === 'headings') label = `Titres du document · ${collectHeadings(editor.state.doc).length}`;
    else label = 'Aucun texte envoyé';
    contextInfo.appendChild(el('span', { text: label }));
    if (scope === 'document' || scope === 'headings') {
      contextInfo.appendChild(el('strong', { text: state.docAuthorized ? 'Envoi autorisé' : 'Autorisation requise' }));
    } else if (scope === 'selection' && !text.trim()) {
      contextInfo.appendChild(el('strong', { text: 'Sélectionnez du texte' }));
    }
    updateRunState();
  }

  /* ------------------------------ Champs ---------------------------------- */
  function buildFields() {
    const def = currentDef();
    clear(fieldsWrap);
    if (!def) return;
    const addField = (label, control, hintText) => {
      fieldsWrap.appendChild(el('div', { class: 'field' }, el('label', { for: control.id, text: label }), control, hintText ? el('p', { class: 'field-hint', text: hintText }) : null));
    };
    const options = def.options || [];
    if (options.includes('tone')) {
      const select = el('select', { class: 'select', id: 'ai-field-tone' });
      for (const [value, label] of Object.entries(state.choices.tones || {})) {
        select.appendChild(el('option', { value, text: label.charAt(0).toUpperCase() + label.slice(1), selected: state.fields.tone === value }));
      }
      select.addEventListener('change', () => { state.fields.tone = select.value; });
      addField('Ton', select);
    }
    if (options.includes('targetLanguage')) {
      const select = el('select', { class: 'select', id: 'ai-field-lang' });
      for (const [value, label] of Object.entries(state.choices.languages || {})) {
        select.appendChild(el('option', { value, text: label.charAt(0).toUpperCase() + label.slice(1), selected: state.fields.targetLanguage === value }));
      }
      select.addEventListener('change', () => { state.fields.targetLanguage = select.value; });
      addField('Langue cible', select);
    }
    if (options.includes('audience')) {
      const input = el('input', { class: 'input', id: 'ai-field-audience', type: 'text', maxlength: '160', placeholder: 'Ex. : débutants, direction générale…', value: state.fields.audience, 'data-autofocus': '' });
      input.addEventListener('input', () => { state.fields.audience = input.value; });
      addField('Public visé', input);
    }
    if (options.includes('question')) {
      const area = el('textarea', { class: 'textarea', id: 'ai-field-question', rows: '2', maxlength: '1000', placeholder: 'Votre question sur le texte…', 'data-autofocus': '' });
      area.value = state.fields.question;
      area.addEventListener('input', () => { state.fields.question = area.value; });
      addField('Question', area);
    }
    if (def.brief) {
      const area = el('textarea', { class: 'textarea', id: 'ai-field-brief', rows: def.group === 'generation' ? '4' : '2', maxlength: '4000' });
      const isGeneration = def.group === 'generation';
      area.placeholder = isGeneration
        ? 'Décrivez le document attendu : objet, destinataire, points essentiels, ton…'
        : 'Précisions ou sujet (facultatif)…';
      area.value = state.fields.brief;
      area.addEventListener('input', () => { state.fields.brief = area.value; });
      addField(isGeneration ? (def.brief === 'unlessText' ? 'Votre demande (ou sélectionnez un texte source)' : 'Votre demande') : 'Précisions (facultatif)', area);
    }
  }

  /* ------------------------------ Résultats ------------------------------- */
  function hideResult() {
    resultEl.hidden = true;
    resultEl.style.display = 'none';
    clear(resultEl);
  }
  function hideConfirm() {
    confirmWrap.hidden = true;
    clear(confirmWrap);
  }
  function setStatus(message, kind = 'error') {
    if (!message) { statusEl.hidden = true; clear(statusEl); return; }
    statusEl.hidden = false;
    statusEl.className = `ai-status is-${kind}`;
    statusEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    statusEl.textContent = message;
  }
  function updateRunState() {
    const def = currentDef();
    let disabled = state.busy || state.loadingActions || !state.configured || !def;
    if (def && !scopeAvailable(state.scope)) disabled = true;
    if (def && state.scope === 'document' && !state.docAuthorized) disabled = false; // le clic demande l'autorisation
    if (def && state.scope === 'selection' && def.kind !== 'html') { /* texte vide → bloqué par scopeAvailable */ }
    runBtn.disabled = disabled || !scopeAvailable(state.scope);
    runBtn.querySelector('span').textContent = state.busy ? 'Génération en cours…' : 'Proposer';
    runBtn.setAttribute('aria-busy', state.busy ? 'true' : 'false');
  }

  function refreshNotice() {
    clear(notice);
    if (state.loadingActions) { notice.hidden = false; notice.className = 'ai-status is-info'; notice.textContent = 'Chargement des actions…'; return; }
    if (state.actionsError) { notice.hidden = false; notice.className = 'ai-status is-error'; notice.setAttribute('role', 'alert'); notice.textContent = state.actionsError; return; }
    if (!state.configured) {
      notice.hidden = false; notice.className = 'ai-status is-error'; notice.setAttribute('role', 'alert');
      notice.textContent = `Service IA indisponible : ${state.reason || 'non configuré sur le serveur.'} Aucune réponse simulée ne sera affichée.`;
      return;
    }
    notice.hidden = true; notice.textContent = ''; notice.className = ''; notice.removeAttribute('role');
  }

  const providerLabel = () => {
    if (!state.configured) return '';
    const name = state.provider === 'anthropic' ? 'Anthropic' : 'API compatible OpenAI';
    return `Fournisseur : ${name} · modèle ${state.model} · quota quotidien ${state.limits.dailyLimit} requêtes par compte.`;
  };

  function applyInfo(meta) {
    if (meta?.quota) providerNote.textContent = `${providerLabel()} Dernière requête : ${meta.quota.used}/${meta.quota.limit} aujourd’hui.`;
  }

  function actionButton(label, iconName, primary, onClick) {
    return el('button', { class: `btn btn-sm ${primary ? 'btn-primary' : ''}`, type: 'button', html: `${icon(iconName)}<span>${label}</span>`, onclick: onClick });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Texte copié dans le presse-papiers.');
    } catch {
      toast('Copie impossible dans cet environnement.', 'error');
    }
  }

  function afterApplied(message) {
    hideResult();
    setStatus(`${message} Utilisez « Annuler » (Ctrl+Z) pour revenir en arrière.`, 'info');
    if (handlers.onApplied) handlers.onApplied();
  }

  /* ---------------------- Application des propositions -------------------- */
  function applyPlainSelection(pending, text) {
    const { state: editorState } = editor;
    const { from, to } = pending;
    if (editorState.doc.textBetween(from, to, '\n\n') !== pending.text) {
      setStatus('Le document a changé depuis la proposition. Relancez l’action pour éviter d’appliquer un texte obsolète.', 'error');
      return;
    }
    const isSingleLine = !/\n\s*\n/.test(text.trim()) && !text.includes('\n');
    if (isSingleLine) {
      const marks = editorState.doc.resolve(from).marks();
      const node = editorState.schema.text(text.replace(/\s*\n\s*/g, ' '), marks);
      const tr = editorState.tr.replaceWith(from, to, node);
      tr.setSelection(editorState.selection.constructor.near(tr.doc.resolve(from + node.nodeSize)));
      editor.view.dispatch(tr);
      editor.commands.focus();
    } else {
      const json = plainToJson(text);
      editor.chain().focus().deleteRange({ from, to }).insertContent(json.content).run();
    }
    afterApplied('Proposition appliquée à la sélection.');
  }

  async function applyPlainDocument(text) {
    const ok = await confirmDialog({
      title: 'Remplacer tout le contenu du document ?',
      message: 'Le texte proposé remplacera l’intégralité du document : titres, listes, tableaux, images et mise en forme seront perdus (annulable avec Ctrl+Z). Pour conserver la mise en forme, préférez une action sur une sélection.',
      confirmLabel: 'Remplacer le document',
      danger: true
    });
    if (!ok) return;
    editor.chain().focus().setContent(plainToJson(text)).run();
    afterApplied('Proposition appliquée au document.');
  }

  function insertPlainAtCursor(text, append = false) {
    const json = plainToJson(text).content;
    if (append) {
      const end = editor.state.doc.content.size;
      editor.chain().focus().insertContentAt(end, [{ type: 'paragraph' }, ...json]).run();
    } else {
      editor.chain().focus().insertContent(json).run();
    }
    afterApplied(append ? 'Texte ajouté à la fin du document.' : 'Texte inséré au curseur.');
  }

  function insertHtml(parsed, append = false) {
    if (append) {
      const end = editor.state.doc.content.size;
      editor.chain().focus().insertContentAt(end, [{ type: 'paragraph' }, ...parsed.content]).run();
      afterApplied('Contenu ajouté à la fin du document.');
    } else {
      editor.chain().focus().insertContent(parsed.content).run();
      afterApplied('Contenu inséré au curseur.');
    }
  }

  function segmentsPreview(pending, resultSegments) {
    const wrap = el('div', { class: 'ai-segments' });
    const escaped = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.textContent || ''; };
    for (let i = 0; i < pending.length; i += 1) {
      if (i >= 12) { wrap.appendChild(el('p', { class: 'ai-hint', text: `… et ${pending.length - 12} autre(s) paragraphe(s).` })); break; }
      wrap.appendChild(el('div', { class: 'ai-segment old' }, el('span', { text: 'Original' }), escaped(pending[i].html)));
      wrap.appendChild(el('div', { class: 'ai-segment' }, el('span', { text: 'Traduction' }), escaped(resultSegments[i] || '')));
    }
    return wrap;
  }

  function renderResult(def, response, request) {
    hideResult();
    hideConfirm();
    resultEl.hidden = false;
    resultEl.style.display = 'flex';
    resultEl.style.flexDirection = 'column';
    clear(resultEl);
    const shape = el('div', { class: 'ai-result' });
    const kind = response.kind;
    const r = response.result || {};
    const meta = response.meta || {};
    const headEl = el('div', { class: 'ai-result-head' },
      el('strong', { text: def.title }),
      el('span', { class: 'ai-badge', text: kind === 'html' ? 'Proposition structurée' : kind === 'translate' ? 'Traduction' : 'Proposition' }),
      el('span', { class: 'spacer' }),
      el('span', { text: meta.model || meta.provider || '' })
    );
    shape.appendChild(headEl);
    const actions = el('div', { class: 'ai-result-actions' });
    const refuse = () => { hideResult(); setStatus('Proposition refusée : le document n’a pas été modifié.', 'info'); };

    if (kind === 'plain') {
      const text = r.text || '';
      shape.appendChild(el('div', { class: 'ai-diff' },
        el('div', { class: 'ai-diff-label', text: 'Texte actuel (envoyé)' }),
        el('div', { class: 'ai-diff-old', text: request.sentText.length > 900 ? `${request.sentText.slice(0, 900)}…` : request.sentText }),
        el('div', { class: 'ai-diff-label', text: 'Proposition' }),
        el('div', { class: 'ai-preview white-space', text })
      ));
      if (request.scope === 'selection') {
        actions.appendChild(actionButton('Remplacer la sélection', 'check', true, () => applyPlainSelection(request.pending, text)));
        actions.appendChild(actionButton('Insérer au curseur', 'plus', false, () => insertPlainAtCursor(text)));
      } else {
        actions.appendChild(actionButton('Remplacer le document…', 'check', true, () => applyPlainDocument(text)));
        actions.appendChild(actionButton('Insérer au curseur', 'plus', false, () => insertPlainAtCursor(text)));
      }
      actions.appendChild(actionButton('Refuser', 'x', false, refuse));
    } else if (kind === 'html') {
      let parsed;
      try {
        parsed = parseGeneratedHtml(editor, r.html || '');
      } catch {
        setStatus('La proposition n’a pas pu être interprétée. Aucune modification n’a été appliquée.', 'error');
        return;
      }
      const preview = el('div', { class: 'ai-preview', html: parsed.previewHtml });
      shape.appendChild(preview);
      actions.appendChild(actionButton('Insérer au curseur', 'check', true, () => insertHtml(parsed, false)));
      actions.appendChild(actionButton('Ajouter à la fin', 'plus', false, () => insertHtml(parsed, true)));
      actions.appendChild(actionButton('Copier', 'copy', false, () => copyText(preview.textContent || '')));
      actions.appendChild(actionButton('Refuser', 'x', false, refuse));
    } else if (kind === 'translate') {
      const newSegments = r.segments || [];
      const targets = request.pending;
      shape.appendChild(segmentsPreview(targets, newSegments));
      actions.appendChild(actionButton(request.scope === 'selection' ? 'Appliquer aux paragraphes' : 'Appliquer la traduction', 'check', true, () => {
        const error = applyTranslatedSegments(editor, targets, newSegments);
        if (error) { setStatus(error, 'error'); return; }
        afterApplied('Traduction appliquée. Les titres, listes, tableaux et la mise en forme en ligne ont été conservés.');
      }));
      actions.appendChild(actionButton('Refuser', 'x', false, refuse));
    } else {
      const text = r.text || '';
      shape.appendChild(el('div', { class: 'ai-preview white-space', text }));
      actions.appendChild(actionButton('Insérer au curseur', 'plus', true, () => insertPlainAtCursor(text)));
      actions.appendChild(actionButton('Ajouter à la fin', 'plus', false, () => insertPlainAtCursor(text, true)));
      actions.appendChild(actionButton('Copier', 'copy', false, () => copyText(text)));
      actions.appendChild(actionButton('Fermer', 'x', false, refuse));
    }
    shape.appendChild(actions);
    resultEl.appendChild(shape);
    applyInfo(meta);
  }

  /* ------------------------------- Requête -------------------------------- */
  async function runRequest() {
    if (state.busy) return;
    const def = currentDef();
    if (!def) return;
    hideResult();
    hideConfirm();
    setStatus('');
    const scope = state.scope;
    if (!scopeAvailable(scope)) {
      setStatus(scope === 'selection' ? 'Sélectionnez d’abord du texte dans le document.' : 'Le document ne contient aucun texte à envoyer.', 'error');
      return;
    }
    if (scope === 'document' && !state.docAuthorized) {
      askDocumentAuthorization();
      return;
    }
    const text = textForScope(scope);
    const options = { tone: state.fields.tone, targetLanguage: state.fields.targetLanguage, audience: state.fields.audience.trim(), question: state.fields.question.trim(), brief: state.fields.brief.trim() };
    const payload = { action: def.id, scope, options };
    let extra = {};
    if (def.kind === 'translate') {
      const collected = collectSegments(editor, scope);
      if (collected.error) { setStatus(collected.error, 'error'); return; }
      payload.segments = collected.segments.map((s) => s.html);
      extra = { pending: collected.segments, sentText: collected.segments.map((s) => s.text).join('\n\n') };
    } else if (scope !== 'none') {
      payload.text = text;
      extra = { sentText: text, pending: scope === 'selection' && def.kind === 'plain' ? { from: editor.state.selection.from, to: editor.state.selection.to, text, scope } : null };
    } else {
      extra = { sentText: '', pending: null };
    }
    if (def.kind === 'plain' && scope === 'selection' && !text.trim()) {
      setStatus('Sélectionnez d’abord du texte dans le document.', 'error');
      return;
    }
    if (def.brief === 'unlessText' && !text.trim() && options.brief.length < 3) {
      setStatus('Décrivez le document à générer (ou sélectionnez un texte source).', 'error');
      return;
    }
    if (def.brief === 'required' && options.brief.length < 3) {
      setStatus('Décrivez ce que vous souhaitez rédiger.', 'error');
      return;
    }
    if ((def.options || []).includes('question') && options.question.length < 3) {
      setStatus('Saisissez votre question.', 'error');
      return;
    }
    if ((def.options || []).includes('audience') && options.audience.length < 2) {
      setStatus('Précisez le public visé.', 'error');
      return;
    }

    state.busy = true;
    updateRunState();
    const loading = el('div', { class: 'ai-typing' }, el('i'), el('i'), el('i'), el('span', { text: 'L’assistant rédige une proposition…' }));
    statusEl.hidden = false; statusEl.className = 'ai-status is-info'; clear(statusEl); statusEl.appendChild(loading);
    try {
      const response = await api.aiRun(payload);
      state.pending = { def, response, request: { scope, ...extra } };
      setStatus('');
      renderResult(def, response, state.pending.request);
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Erreur inattendue lors de l’appel au service IA.';
      setStatus(`${message} Aucune modification n’a été appliquée.`, 'error');
      if (error instanceof ApiError && error.status === 401 && handlers.onUnauthorized) handlers.onUnauthorized();
    } finally {
      state.busy = false;
      updateRunState();
    }
  }

  function askDocumentAuthorization() {
    clear(confirmWrap);
    confirmWrap.hidden = false;
    const chars = textForScope('document').length;
    const label = state.scope === 'headings'
      ? `Envoyer les titres du document (${collectHeadings(editor.state.doc).length}) au service IA ?`
      : `Envoyer tout le document (${chars.toLocaleString('fr-FR')} caractères) au service IA pour cette action ?`;
    confirmWrap.appendChild(el('p', { text: `${label} Seul le texte nécessaire à l’action demandée est transmis.` }));
    const row = el('div', { class: 'row' },
      el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: 'Autoriser et envoyer', onclick: () => { state.docAuthorized = true; hideConfirm(); refreshContext(); runRequest(); } }),
      el('button', { class: 'btn btn-sm', type: 'button', text: 'Annuler', onclick: () => { hideConfirm(); } })
    );
    confirmWrap.appendChild(row);
    confirmWrap.scrollIntoView({ block: 'nearest' });
  }

  /* ------------------------------ Événements ------------------------------ */
  actionSelect.addEventListener('change', () => {
    state.actionId = actionSelect.value;
    state.pending = null;
    const def = currentDef();
    state.scope = pickDefaultScope(def);
    hideResult(); hideConfirm(); setStatus('');
    buildFields();
    refreshContext();
  });

  runBtn.addEventListener('click', runRequest);

  const onSelectionChange = () => { refreshContext(); };
  editor.on('selectionUpdate', onSelectionChange);
  editor.on('update', onSelectionChange);

  /* ------------------------------ Chargement ------------------------------ */
  async function load() {
    refreshNotice();
    updateRunState();
    try {
      const data = await api.aiActions();
      state.actions = data.actions || [];
      state.choices = data.choices || state.choices;
      state.configured = Boolean(data.configured);
      state.reason = data.reason || '';
      state.limits = data.limits || state.limits;
      state.provider = data.provider;
      state.model = data.model;
      state.loadingActions = false;
      state.actionsError = null;
      clear(actionSelect);
      for (const [group, label] of GROUPS) {
        const items = state.actions.filter((action) => action.group === group);
        if (!items.length) continue;
        const og = el('optgroup', { label });
        for (const action of items) og.appendChild(el('option', { value: action.id, text: action.title }));
        actionSelect.appendChild(og);
      }
      if (!state.actionId && state.actions.length) state.actionId = state.actions[0].id;
      if (state.actionId) actionSelect.value = state.actionId;
      buildFields();
      refreshContext();
      refreshNotice();
      providerNote.textContent = providerLabel();
    } catch (error) {
      state.loadingActions = false;
      state.configured = false;
      state.actionsError = error instanceof ApiError && error.status === 401
        ? 'Session expirée : reconnectez-vous pour utiliser l’assistant.'
        : `Impossible de charger l’assistant : ${error.message || 'serveur injoignable.'}`;
      if (error instanceof ApiError && error.status === 401 && handlers.onUnauthorized) handlers.onUnauthorized();
    }
    refreshNotice();
    updateRunState();
  }

  refreshContext();
  refreshNotice();
  load();

  return {
    refreshContext,
    destroy() {
      editor.off('selectionUpdate', onSelectionChange);
      editor.off('update', onSelectionChange);
    }
  };
}
