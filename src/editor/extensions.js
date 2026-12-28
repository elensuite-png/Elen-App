/* Extensions Tiptap / ProseMirror d'Elen Docs.
   Schéma volontairement limité aux nœuds validés par le serveur (server/http.mjs). */
import { Extension, Node, mergeAttributes } from '@tiptap/core';
import { TextSelection, NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import FontFamily from '@tiptap/extension-font-family';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';

/* Taille de police : attribut du mark textStyle, exprimé en points (ex. « 14pt »). */
export const FontSize = Extension.create({
  name: 'fontSize',
  addOptions() {
    return { types: ['textStyle'] };
  },
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        fontSize: {
          default: null,
          parseHTML: (element) => (element.style.fontSize ? element.style.fontSize.replace(/\s+/g, '') : null),
          renderHTML: (attributes) => (attributes.fontSize ? { style: `font-size: ${attributes.fontSize}` } : {})
        }
      }
    }];
  }
});

/* Interligne par bloc (paragraphes et titres) ; le réglage global reste dans les réglages de page. */
export const LineHeight = Extension.create({
  name: 'lineHeight',
  addOptions() {
    return { types: ['paragraph', 'heading'] };
  },
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        lineHeight: {
          default: null,
          parseHTML: (element) => element.style.lineHeight || null,
          renderHTML: (attributes) => (attributes.lineHeight ? { style: `line-height: ${attributes.lineHeight}` } : {})
        }
      }
    }];
  }
});

/* Si le curseur est dans un tableau, un saut de page ou un sommaire inséré depuis
   la barre d'outils est placé juste APRÈS le tableau (jamais dans une cellule). */
function tableExitPosition(state) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'table') return $from.after(depth);
  }
  return null;
}

/* Place le curseur dans le bloc de texte qui suit un nœud atomique inséré (saut de page,
   image, sommaire). S'il n'y en a pas — insertion en fin de document — un paragraphe vide
   est ajouté, pour que l'utilisateur puisse continuer à écrire sans remplacer le nœud. */
function placeCursorAfterAtom(tr, schema, endPos) {
  const $end = tr.doc.resolve(endPos);
  const parent = $end.parent;
  const next = $end.index() < parent.childCount ? parent.child($end.index()) : null;
  if (!next || !next.isTextblock) tr.insert(endPos, schema.nodes.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, endPos + 1));
}

/* Saut de page explicite (respecté à l'aperçu / impression et à l'export DOCX). */
export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-page-break]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-page-break': 'true', class: 'page-break', role: 'separator', 'aria-label': 'Saut de page' })];
  },
  addCommands() {
    return {
      setPageBreak: () => ({ state, tr, dispatch }) => {
        const { schema, selection } = state;
        let from = selection.from;
        let to = selection.to;
        const afterTable = tableExitPosition(state);
        if (afterTable !== null) {
          from = to = afterTable;
        } else if (selection.empty && selection.$from.parent.isTextblock && selection.$from.parent.content.size === 0) {
          // Paragraphe vide : le saut de page le remplace (pas de paragraphe vide résiduel).
          from = selection.$from.before(selection.$from.depth);
          to = selection.$from.after(selection.$from.depth);
        } else if (!selection.empty) {
          // Ne jamais effacer du contenu : on insère après la sélection.
          from = to = selection.to;
        }
        const node = schema.nodes.pageBreak.create();
        if (dispatch) {
          tr.replaceWith(from, to, node);
          placeCursorAfterAtom(tr, schema, from + node.nodeSize);
        }
        return true;
      }
    };
  }
});

export function collectHeadings(doc) {
  const entries = [];
  doc.descendants((node) => {
    if (node.type.name === 'heading') {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text) entries.push({ level: Math.min(4, Math.max(1, Number(node.attrs.level) || 2)), text: text.slice(0, 250) });
    }
  });
  return entries;
}

const sameEntries = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

/* Sommaire automatique : bloc atomique dont les entrées reflètent les titres du document.
   Il est recalculé automatiquement (sans entrée d'historique) quand les titres changent. */
export const TocBlock = Node.create({
  name: 'tocBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      entries: {
        default: [],
        parseHTML: (element) => {
          const rows = [...element.querySelectorAll('.toc-entry')];
          if (!rows.length) return [];
          return rows.map((row) => ({
            level: Math.min(4, Math.max(1, Number(row.dataset.tocLevel) || Number((/toc-level-(\d)/.exec(row.className) || [])[1]) || 1)),
            text: row.textContent.trim().slice(0, 250)
          })).filter((entry) => entry.text);
        }
      }
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-toc]' }];
  },
  renderHTML({ node }) {
    const entries = Array.isArray(node.attrs.entries) ? node.attrs.entries : [];
    const rows = entries.length
      ? entries.map((entry) => ['div', { class: `toc-entry toc-level-${entry.level}`, 'data-toc-level': String(entry.level) }, entry.text])
      : [['div', { class: 'toc-empty' }, 'Sommaire vide — ajoutez des titres puis mettez à jour le sommaire.']];
    return ['div', { 'data-toc': 'true', class: 'toc-block', title: 'Sommaire automatique' }, ['div', { class: 'toc-title' }, 'Sommaire'], ...rows];
  },
  addCommands() {
    return {
      insertToc: () => ({ state, tr, dispatch }) => {
        const { schema, selection } = state;
        const node = schema.nodes.tocBlock.create({ entries: collectHeadings(state.doc) });
        let from = selection.from;
        let to = selection.to;
        const afterTable = tableExitPosition(state);
        const { $from, empty } = selection;
        if (afterTable !== null) {
          from = to = afterTable;
        } else if (empty && $from.parent.isTextblock && $from.parent.content.size > 0 && $from.parentOffset === 0) {
          // Curseur au début d'un bloc : le sommaire est inséré avant lui, sans couper le texte.
          from = to = $from.before($from.depth);
        } else if (!empty) {
          from = to = selection.to;
        }
        if (dispatch) {
          tr.replaceWith(from, to, node);
          placeCursorAfterAtom(tr, schema, from + node.nodeSize);
        }
        return true;
      }
    };
  }
});

/* Image : insérée comme bloc, sans jamais remplacer le texte sélectionné ; le curseur passe
   dans le paragraphe qui suit (créé au besoin en fin de document). */
const ElenImage = Image.extend({
  addCommands() {
    return {
      ...(this.parent ? this.parent() : {}),
      setImage: (options) => ({ state, tr, dispatch }) => {
        const { schema, selection } = state;
        let from = selection.from;
        let to = selection.to;
        if (selection instanceof NodeSelection) {
          // Un nœud (image, saut de page…) est sélectionné : on le remplace.
        } else if (selection.empty && selection.$from.parent.isTextblock && selection.$from.parent.content.size === 0) {
          from = selection.$from.before(selection.$from.depth);
          to = selection.$from.after(selection.$from.depth);
        } else if (!selection.empty) {
          from = to = selection.to;
        }
        const node = schema.nodes.image.create({ src: options.src, alt: options.alt ?? null, title: options.title ?? null });
        if (dispatch) {
          tr.replaceWith(from, to, node);
          placeCursorAfterAtom(tr, schema, from + node.nodeSize);
        }
        return true;
      }
    };
  }
});

export const editorExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4] },
    codeBlock: { HTMLAttributes: { class: 'code-block' } }
  }),
  Underline,
  TextStyle,
  Color,
  FontFamily.configure({ types: ['textStyle'] }),
  FontSize,
  Highlight.configure({ multicolor: true }),
  LineHeight,
  TextAlign.configure({ types: ['heading', 'paragraph'] }),
  Link.configure({
    openOnClick: false,
    autolink: true,
    linkOnPaste: true,
    protocols: ['http', 'https', 'mailto'],
    HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' }
  }),
  ElenImage.configure({ inline: false, allowBase64: true }),
  Table.configure({ resizable: false, allowTableNodeSelection: true }),
  TableRow,
  TableHeader,
  TableCell,
  PageBreak,
  TocBlock,
  Placeholder.configure({ placeholder: 'Commencez à écrire…' })
];

/** Recalcule les entrées des sommaires si les titres du document ont changé. */
export function refreshTocs(editor) {
  if (!editor || editor.isDestroyed) return false;
  const entries = collectHeadings(editor.state.doc);
  const updates = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'tocBlock' && !sameEntries(node.attrs.entries, entries)) updates.push({ pos, node });
  });
  if (!updates.length) return false;
  const tr = editor.state.tr;
  for (const { pos, node } of updates) tr.setNodeMarkup(pos, undefined, { ...node.attrs, entries });
  tr.setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  return true;
}

/** Remplace les entrées du sommaire sans attendre (commande manuelle). */
export function updateTocsNow(editor) {
  return refreshTocs(editor);
}
