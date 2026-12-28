/* Barre d'outils compacte de l'éditeur. Toutes les commandes agissent sur le vrai éditeur Tiptap. */
import { icon, openPopover, menuItem, closePopover } from '../lib/ui.js';

export const FONT_FAMILIES = ['Satoshi', 'Georgia', 'Times New Roman', 'Arial', 'Courier New'];
export const FONT_SIZES = ['9pt', '10pt', '11pt', '12pt', '14pt', '16pt', '18pt', '20pt', '24pt', '28pt', '32pt', '36pt', '48pt', '72pt'];

const TEXT_COLORS = ['#1b2624', '#55625e', '#b24e29', '#8a3a1c', '#c26a3d', '#2f6e6a', '#1f4b48', '#a1362b', '#2b5f9e', '#6b4a8a'];
const HIGHLIGHT_COLORS = ['#fbe0cf', '#f8dcd6', '#fdeeb5', '#d8efe4', '#d9e8f5', '#e8e0f5', '#e9e5df', '#ffd0cc'];

function glyph(text, style = '') {
  return `<span class="txt-glyph" style="${style}">${text}</span>`;
}

function tbButton(cmd, title, content, extraClass = '') {
  return `<button type="button" class="tool-btn ${extraClass}" data-cmd="${cmd}" title="${title}" aria-label="${title}" aria-pressed="false">${content}</button>`;
}

export function initToolbar(container, editor, handlers = {}) {
  const fontOptions = FONT_FAMILIES.map((f) => `<option value="${f}">${f}</option>`).join('');
  const sizeOptions = FONT_SIZES.map((s) => `<option value="${s}">${parseInt(s, 10)} pt</option>`).join('');
  container.innerHTML = `
    <div class="toolbar-group" role="group" aria-label="Historique">
      ${tbButton('undo', 'Annuler (Ctrl+Z)', icon('undo'))}
      ${tbButton('redo', 'Rétablir (Ctrl+Y)', icon('redo'))}
    </div>
    <div class="toolbar-group" role="group" aria-label="Style et police">
      <select class="tool-select select" id="tb-style" title="Style de paragraphe" aria-label="Style de paragraphe">
        <option value="p">Paragraphe</option>
        <option value="h1">Titre 1</option>
        <option value="h2">Titre 2</option>
        <option value="h3">Titre 3</option>
        <option value="h4">Titre 4</option>
        <option value="blockquote">Citation</option>
        <option value="codeBlock">Bloc de code</option>
      </select>
      <select class="tool-select select" id="tb-font" title="Police" aria-label="Police">
        <option value="">Police</option>
        ${fontOptions}
      </select>
      <select class="tool-select select" id="tb-size" title="Taille du texte" aria-label="Taille du texte">
        <option value="">Taille</option>
        ${sizeOptions}
      </select>
      <select class="tool-select select" id="tb-lineheight" title="Interligne du paragraphe" aria-label="Interligne du paragraphe">
        <option value="">Interligne</option>
        <option value="1">1,0</option>
        <option value="1.15">1,15</option>
        <option value="1.5">1,5</option>
        <option value="2">2,0</option>
      </select>
    </div>
    <div class="toolbar-group" role="group" aria-label="Mise en forme du texte">
      ${tbButton('bold', 'Gras (Ctrl+B)', glyph('B', 'font-weight:700'))}
      ${tbButton('italic', 'Italique (Ctrl+I)', glyph('I', 'font-family:Georgia,serif;font-style:italic'))}
      ${tbButton('underline', 'Souligné (Ctrl+U)', glyph('U', 'text-decoration:underline;text-underline-offset:2px'))}
      ${tbButton('strike', 'Barré', glyph('S', 'text-decoration:line-through'))}
      <button type="button" class="tool-btn" id="tb-color" title="Couleur du texte" aria-label="Couleur du texte" aria-haspopup="menu" aria-expanded="false">
        <span class="txt-glyph" style="font-weight:700">A</span><span class="color-bar" id="tb-color-bar" style="position:absolute;bottom:5px;left:8px;right:8px;height:3px;border-radius:2px;background:#1b2624"></span>
      </button>
      <button type="button" class="tool-btn" id="tb-highlight" title="Surlignage" aria-label="Surlignage" aria-haspopup="menu" aria-expanded="false">
        <span class="txt-glyph" style="font-weight:700;background:linear-gradient(transparent 55%, #fdeeb5 55%)">H</span>
      </button>
    </div>
    <div class="toolbar-group" role="group" aria-label="Alignement">
      ${tbButton('align-left', 'Aligner à gauche', icon('align-left'))}
      ${tbButton('align-center', 'Centrer', icon('align-center'))}
      ${tbButton('align-right', 'Aligner à droite', icon('align-right'))}
      ${tbButton('align-justify', 'Justifier', icon('align-justify'))}
    </div>
    <div class="toolbar-group" role="group" aria-label="Listes">
      ${tbButton('bulletList', 'Liste à puces', icon('list-bullet'))}
      ${tbButton('orderedList', 'Liste numérotée', icon('list-ordered'))}
    </div>
    <div class="toolbar-group" role="group" aria-label="Insertion">
      ${tbButton('link', 'Insérer un lien', icon('link'))}
      ${tbButton('image', 'Insérer une image', icon('image'))}
      ${tbButton('table', 'Tableau', icon('table'))}
      ${tbButton('pageBreak', 'Insérer un saut de page', icon('page-break'))}
      ${tbButton('toc', 'Insérer le sommaire automatique', icon('book'))}
      ${tbButton('find', 'Rechercher et remplacer (Ctrl+F)', icon('search'))}
    </div>
    <div class="toolbar-group" role="group" aria-label="Assistant IA">
      <button type="button" class="tool-btn ai-btn" id="tb-ai" title="Assistant IA" aria-label="Ouvrir l’Assistant IA" aria-pressed="false">${icon('sparkles')}<span>Assistant IA</span></button>
    </div>`;

  const q = (sel) => container.querySelector(sel);
  const buttons = new Map();
  container.querySelectorAll('[data-cmd]').forEach((btn) => buttons.set(btn.dataset.cmd, btn));
  const styleSel = q('#tb-style');
  const fontSel = q('#tb-font');
  const sizeSel = q('#tb-size');
  const lineSel = q('#tb-lineheight');
  const colorBtn = q('#tb-color');
  const colorBar = q('#tb-color-bar');
  const highlightBtn = q('#tb-highlight');
  const aiBtn = q('#tb-ai');

  const run = (fn) => { fn(); refresh(); };

  const applyLineHeight = (value) => {
    const lineHeight = value || null;
    editor.chain().focus().updateAttributes('paragraph', { lineHeight }).run();
    editor.chain().focus().updateAttributes('heading', { lineHeight }).run();
  };

  const commandMap = {
    undo: () => editor.chain().focus().undo().run(),
    redo: () => editor.chain().focus().redo().run(),
    bold: () => editor.chain().focus().toggleBold().run(),
    italic: () => editor.chain().focus().toggleItalic().run(),
    underline: () => editor.chain().focus().toggleUnderline().run(),
    strike: () => editor.chain().focus().toggleStrike().run(),
    'align-left': () => editor.chain().focus().setTextAlign('left').run(),
    'align-center': () => editor.chain().focus().setTextAlign('center').run(),
    'align-right': () => editor.chain().focus().setTextAlign('right').run(),
    'align-justify': () => editor.chain().focus().setTextAlign('justify').run(),
    bulletList: () => editor.chain().focus().toggleBulletList().run(),
    orderedList: () => editor.chain().focus().toggleOrderedList().run(),
    pageBreak: () => editor.chain().focus().setPageBreak().run(),
    toc: () => {
      editor.chain().focus().insertToc().run();
      if (handlers.onTocInserted) handlers.onTocInserted();
    },
    link: () => handlers.onLink && handlers.onLink(),
    image: () => handlers.onImage && handlers.onImage(),
    find: () => handlers.onFind && handlers.onFind(),
    table: () => openTableMenu(),
    undoDisabled: () => {}
  };

  container.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-cmd]');
    if (!btn || !container.contains(btn)) return;
    const cmd = btn.dataset.cmd;
    if (commandMap[cmd]) run(commandMap[cmd]);
  });

  styleSel.addEventListener('change', () => {
    const value = styleSel.value;
    run(() => {
      if (value === 'p') editor.chain().focus().setParagraph().run();
      else if (value === 'blockquote') editor.chain().focus().toggleBlockquote().run();
      else if (value === 'codeBlock') editor.chain().focus().toggleCodeBlock().run();
      else editor.chain().focus().setHeading({ level: Number(value.slice(1)) }).run();
    });
  });

  fontSel.addEventListener('change', () => {
    const value = fontSel.value;
    run(() => {
      if (!value) editor.chain().focus().unsetFontFamily().run();
      else editor.chain().focus().setFontFamily(value).run();
    });
  });

  sizeSel.addEventListener('change', () => {
    const value = sizeSel.value;
    run(() => {
      if (!value) editor.chain().focus().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run();
      else editor.chain().focus().setMark('textStyle', { fontSize: value }).run();
    });
  });

  lineSel.addEventListener('change', () => {
    const value = lineSel.value;
    applyLineHeight(value);
    refresh();
  });

  function openColorPopover(anchor, { title, colors, onPick, onClear }) {
    const wrap = document.createDocumentFragment();
    wrap.appendChild(Object.assign(document.createElement('div'), { className: 'menu-label', textContent: title }));
    const grid = document.createElement('div');
    grid.className = 'swatch-grid';
    for (const hex of colors) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'swatch';
      swatch.style.background = hex;
      swatch.title = hex;
      swatch.setAttribute('aria-label', `Couleur ${hex}`);
      swatch.addEventListener('click', () => { closePopover(); onPick(hex); refresh(); editor.commands.focus(); });
      grid.appendChild(swatch);
    }
    wrap.appendChild(grid);
    wrap.appendChild(menuItem('x', onClear.label, () => { onClear.fn(); refresh(); editor.commands.focus(); }));
    openPopover(anchor, wrap, { label: title });
  }

  colorBtn.addEventListener('click', () => {
    openColorPopover(colorBtn, {
      title: 'Couleur du texte',
      colors: TEXT_COLORS,
      onPick: (hex) => editor.chain().focus().setColor(hex).run(),
      onClear: { label: 'Couleur par défaut', fn: () => editor.chain().focus().unsetColor().run() }
    });
  });

  highlightBtn.addEventListener('click', () => {
    openColorPopover(highlightBtn, {
      title: 'Surlignage',
      colors: HIGHLIGHT_COLORS,
      onPick: (hex) => editor.chain().focus().setHighlight({ color: hex }).run(),
      onClear: { label: 'Retirer le surlignage', fn: () => editor.chain().focus().unsetHighlight().run() }
    });
  });

  function openTableMenu() {
    const inTable = editor.isActive('table');
    const frag = document.createDocumentFragment();
    if (!inTable) {
      frag.appendChild(menuItem('table', 'Insérer un tableau 3 × 3', () => {
        editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
        refresh();
      }, 'avec en-tête'));
    } else {
      frag.appendChild(Object.assign(document.createElement('div'), { className: 'menu-label', textContent: 'Tableau' }));
      frag.appendChild(menuItem('plus', 'Ajouter une ligne en dessous', () => editor.chain().focus().addRowAfter().run()));
      frag.appendChild(menuItem('plus', 'Ajouter une colonne à droite', () => editor.chain().focus().addColumnAfter().run()));
      frag.appendChild(menuItem('table', 'Basculer la ligne d’en-tête', () => editor.chain().focus().toggleHeaderRow().run()));
      frag.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
      frag.appendChild(menuItem('trash', 'Supprimer la ligne', () => editor.chain().focus().deleteRow().run()));
      frag.appendChild(menuItem('trash', 'Supprimer la colonne', () => editor.chain().focus().deleteColumn().run()));
      frag.appendChild(menuItem('trash', 'Supprimer le tableau', () => editor.chain().focus().deleteTable().run()));
    }
    openPopover(buttons.get('table'), frag, { label: 'Tableau' });
  }

  aiBtn.addEventListener('click', () => {
    if (handlers.onAi) handlers.onAi();
  });

  function setToggle(name, active) {
    const btn = buttons.get(name);
    if (!btn) return;
    btn.classList.toggle('is-active', Boolean(active));
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  function refresh() {
    if (!editor || editor.isDestroyed) return;
    const undoBtn = buttons.get('undo');
    const redoBtn = buttons.get('redo');
    if (undoBtn) undoBtn.disabled = !editor.can().undo();
    if (redoBtn) redoBtn.disabled = !editor.can().redo();

    let style = 'p';
    for (let level = 1; level <= 4; level += 1) {
      if (editor.isActive('heading', { level })) style = `h${level}`;
    }
    if (editor.isActive('blockquote')) style = 'blockquote';
    if (editor.isActive('codeBlock')) style = 'codeBlock';
    if (styleSel.value !== style) styleSel.value = style;

    const textStyle = editor.getAttributes('textStyle');
    const family = FONT_FAMILIES.includes(textStyle.fontFamily) ? textStyle.fontFamily : '';
    if (fontSel.value !== family) fontSel.value = family;
    const size = FONT_SIZES.includes(textStyle.fontSize) ? textStyle.fontSize : '';
    if (sizeSel.value !== size) sizeSel.value = size;
    const line = editor.getAttributes('heading').lineHeight || editor.getAttributes('paragraph').lineHeight || '';
    if (lineSel.value !== line) lineSel.value = line;

    setToggle('bold', editor.isActive('bold'));
    setToggle('italic', editor.isActive('italic'));
    setToggle('underline', editor.isActive('underline'));
    setToggle('strike', editor.isActive('strike'));
    setToggle('align-left', editor.isActive({ textAlign: 'left' }) || (!editor.isActive({ textAlign: 'center' }) && !editor.isActive({ textAlign: 'right' }) && !editor.isActive({ textAlign: 'justify' })));
    setToggle('align-center', editor.isActive({ textAlign: 'center' }));
    setToggle('align-right', editor.isActive({ textAlign: 'right' }));
    setToggle('align-justify', editor.isActive({ textAlign: 'justify' }));
    setToggle('bulletList', editor.isActive('bulletList'));
    setToggle('orderedList', editor.isActive('orderedList'));
    setToggle('link', editor.isActive('link'));
    setToggle('table', editor.isActive('table'));
    colorBar.style.background = textStyle.color || 'var(--ink)';
    highlightBtn.classList.toggle('is-active', editor.isActive('highlight'));
    const activeHighlight = editor.getAttributes('highlight').color;
    const marker = highlightBtn.querySelector('.txt-glyph');
    if (marker) marker.style.background = activeHighlight ? `linear-gradient(transparent 30%, ${activeHighlight} 30%)` : 'linear-gradient(transparent 55%, #fdeeb5 55%)';
    aiBtn.classList.toggle('is-active', Boolean(handlers.isAiOpen && handlers.isAiOpen()));
    aiBtn.setAttribute('aria-pressed', handlers.isAiOpen && handlers.isAiOpen() ? 'true' : 'false');
  }

  editor.on('transaction', refresh);
  editor.on('selectionUpdate', refresh);
  refresh();

  return { refresh };
}
