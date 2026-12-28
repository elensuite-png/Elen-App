/* ==========================================================================
   ELEN DOCS — Erreurs HTTP, cookies, validation des documents
   ========================================================================== */

export class HttpError extends Error {
  constructor(status, code, message, details = {}, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

export const httpError = (status, code, message, details = {}, headers = {}) =>
  new HttpError(status, code, message, details, headers);

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function clientIp(req) {
  // Express ne tient compte de X-Forwarded-For que si trust proxy est activé.
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/* --------------------------------------------------------------------------
   Réglages de page (marges en mm, tailles en pt)
   -------------------------------------------------------------------------- */
export const ALLOWED_FONTS = ['Satoshi', 'Georgia', 'Times New Roman', 'Arial', 'Courier New'];

export const DEFAULT_SETTINGS = Object.freeze({
  pageSize: 'A4',
  orientation: 'portrait',
  margins: { top: 20, right: 20, bottom: 20, left: 20 },
  fontFamily: 'Satoshi',
  fontSize: 11,
  lineHeight: 1.5,
  paragraphSpacing: 8,
  header: { enabled: false, text: '' },
  footer: { enabled: true, text: '', pageNumbers: true }
});

const clampNumber = (value, min, max, fallback) => {
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
};

const cleanLine = (value, max) =>
  String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export function normalizeSettings(input) {
  const base = DEFAULT_SETTINGS;
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const margins = src.margins && typeof src.margins === 'object' ? src.margins : {};
  const header = src.header && typeof src.header === 'object' ? src.header : {};
  const footer = src.footer && typeof src.footer === 'object' ? src.footer : {};
  return {
    pageSize: 'A4',
    orientation: src.orientation === 'landscape' ? 'landscape' : 'portrait',
    margins: {
      top: clampNumber(margins.top, 5, 60, base.margins.top),
      right: clampNumber(margins.right, 5, 60, base.margins.right),
      bottom: clampNumber(margins.bottom, 5, 60, base.margins.bottom),
      left: clampNumber(margins.left, 5, 60, base.margins.left)
    },
    fontFamily: ALLOWED_FONTS.includes(src.fontFamily) ? src.fontFamily : base.fontFamily,
    fontSize: clampNumber(src.fontSize, 8, 36, base.fontSize),
    lineHeight: clampNumber(src.lineHeight, 1, 3, base.lineHeight),
    paragraphSpacing: clampNumber(src.paragraphSpacing, 0, 36, base.paragraphSpacing),
    header: {
      enabled: header.enabled === true,
      text: cleanLine(header.text, 200)
    },
    footer: {
      enabled: footer.enabled === true,
      text: cleanLine(footer.text, 200),
      pageNumbers: footer.pageNumbers === undefined ? base.footer.pageNumbers : footer.pageNumbers === true
    }
  };
}

export function cleanTitle(value) {
  const title = String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return title || 'Document sans titre';
}

/* --------------------------------------------------------------------------
   Contenu ProseMirror (Tiptap) : validation structurelle
   -------------------------------------------------------------------------- */
const ALLOWED_NODES = new Set([
  'doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem',
  'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'image', 'table',
  'tableRow', 'tableHeader', 'tableCell', 'pageBreak', 'tocBlock'
]);
const ALLOWED_MARKS = new Set(['bold', 'italic', 'strike', 'underline', 'code', 'link', 'textStyle', 'highlight']);
const ALLOWED_MARK_ATTRS = {
  link: new Set(['href', 'target', 'rel', 'class']),
  highlight: new Set(['color']),
  textStyle: new Set(['fontFamily', 'fontSize', 'lineHeight', 'color'])
};
const ALLOWED_NODE_ATTRS = new Set([
  'level', 'textAlign', 'src', 'alt', 'title', 'href', 'target', 'rel', 'class',
  'colspan', 'rowspan', 'colwidth', 'language', 'lineHeight', 'pageBreakBeforeHandle',
  'entries'
]);
const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_CHARS = 2_000_000;
const MAX_IMAGE_SRC = 4_500_000;
const IMAGE_DATA_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/;
const LINK_HREF_RE = /^(https?:\/\/|mailto:)/i;

const badContent = (message) => httpError(422, 'VALIDATION_ERROR', 'Le contenu du document est invalide.', { errors: { content: message } });

export function validateContent(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw badContent('Document manquant.');
  if (content.type !== 'doc' || !Array.isArray(content.content)) throw badContent('Structure de document attendue.');
  let serialized;
  try {
    serialized = JSON.stringify(content);
  } catch {
    throw badContent('Contenu non sérialisable.');
  }
  if (serialized.length > MAX_CONTENT_BYTES) throw badContent('Document trop volumineux (8 Mo maximum).');

  let textChars = 0;
  let nodes = 0;
  const stack = [{ node: content, depth: 0 }];
  while (stack.length) {
    const { node, depth } = stack.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw badContent('Nœud invalide.');
    if (typeof node.type !== 'string' || !ALLOWED_NODES.has(node.type)) throw badContent(`Type de nœud non pris en charge : ${String(node.type).slice(0, 30)}.`);
    nodes += 1;
    if (nodes > 60000) throw badContent('Document trop complexe.');
    if (depth > 40) throw badContent('Document trop imbriqué.');

    if (typeof node.text === 'string') {
      if (node.text.length > 500000) throw badContent('Segment de texte trop long.');
      textChars += node.text.length;
      if (textChars > MAX_TEXT_CHARS) throw badContent('Document trop long (2 000 000 caractères maximum).');
    }

    if (node.attrs !== undefined) {
      if (!node.attrs || typeof node.attrs !== 'object' || Array.isArray(node.attrs)) throw badContent('Attributs invalides.');
      for (const [key, value] of Object.entries(node.attrs)) {
        if (value === null || value === undefined) continue;
        if (key === 'src') {
          if (node.type !== 'image') continue;
          if (typeof value !== 'string' || value.length > MAX_IMAGE_SRC || !IMAGE_DATA_RE.test(value)) {
            throw badContent('Seules les images PNG, JPEG, WebP ou GIF intégrées sont acceptées.');
          }
          continue;
        }
        if (key === 'entries') {
          if (!Array.isArray(value) || value.length > 500) throw badContent('Sommaire invalide.');
          for (const entry of value) {
            if (!entry || typeof entry !== 'object' || typeof entry.text !== 'string' || entry.text.length > 300 || ![1, 2, 3, 4].includes(entry.level)) {
              throw badContent('Entrée de sommaire invalide.');
            }
          }
          continue;
        }
        if (!ALLOWED_NODE_ATTRS.has(key)) {
          // Attribut inconnu : ignoré plutôt que stocké (le client le reconstruira).
          delete node.attrs[key];
          continue;
        }
        const scalar = typeof value === 'string' ? value.length <= 2000 : (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean';
        if (!scalar) {
          delete node.attrs[key];
        }
      }
    }

    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks)) throw badContent('Marques de texte invalides.');
      for (const mark of node.marks) {
        if (!mark || typeof mark !== 'object' || !ALLOWED_MARKS.has(mark.type)) throw badContent('Mise en forme non prise en charge.');
        if (mark.attrs && typeof mark.attrs === 'object') {
          for (const [key, value] of Object.entries(mark.attrs)) {
            if (!ALLOWED_MARK_ATTRS[mark.type]?.has(key) || typeof value !== 'string' || value.length > 3000) {
              delete mark.attrs[key];
            }
          }
        }
        if (mark.type === 'link') {
          const href = mark.attrs?.href;
          if (typeof href !== 'string' || !LINK_HREF_RE.test(href) || /[\s\u0000-\u001F]/.test(href)) {
            throw badContent('Lien non autorisé (http, https ou mailto uniquement).');
          }
          if (mark.attrs.target !== '_blank') {
            mark.attrs.target = '_blank';
            mark.attrs.rel = 'noopener noreferrer nofollow';
          }
        }
      }
    }

    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) throw badContent('Contenu de nœud invalide.');
      for (let i = node.content.length - 1; i >= 0; i -= 1) {
        stack.push({ node: node.content[i], depth: depth + 1 });
      }
    }
  }
  return content;
}

export const emptyDocument = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });

export function extractPlainText(content, paragraphBreak = '\n') {
  const parts = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'text' && typeof node.text === 'string') {
      parts.push(node.text);
      return;
    }
    if (node.type === 'hardBreak') {
      parts.push('\n');
      return;
    }
    const block = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock', 'tableRow', 'tableCell', 'tableHeader'].includes(node.type);
    if (block) parts.push(paragraphBreak);
    if (Array.isArray(node.content)) node.content.forEach(walk);
    if (block) parts.push(paragraphBreak);
  };
  walk(content);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

export function countWords(content) {
  const text = extractPlainText(content, ' ');
  const matches = text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

export function excerptOf(content, max = 150) {
  const text = extractPlainText(content, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
