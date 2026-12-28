/* Conversion bureautique, chargée à la demande (import/export DOCX) pour ne pas
   alourdir le démarrage de l'application. Export : docx. Import : mammoth. */
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table as DocxTable, TableRow as DocxTableRow,
  TableCell as DocxTableCell, WidthType, ImageRun, PageBreak as DocxPageBreak, Header, Footer, PageNumber,
  PageOrientation, BorderStyle, ShadingType, UnderlineType, ExternalHyperlink, LevelFormat, LineRuleType,
  convertMillimetersToTwip
} from 'docx';
import mammoth from 'mammoth';
import { generateJSON } from '@tiptap/core';
import { editorExtensions } from '../editor/extensions.js';

const PIXEL_TRANSPARENT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MAX_EMBEDDED_IMAGE_B64 = 2_600_000;
const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,/i;
const PT_TO_TWIPS = 20;
const PT_TO_HALF_POINTS = 2;

/* --------------------------------- DOCX ---------------------------------- */
const hex = (value, fallback = null) => {
  if (typeof value !== 'string') return fallback;
  const raw = value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(raw)) return raw.toUpperCase();
  if (/^[0-9a-f]{3}$/i.test(raw)) return raw.split('').map((c) => c + c).join('').toUpperCase();
  return fallback;
};

const ptOf = (value, fallback = null) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const m = /([\d.]+)\s*pt/i.exec(String(value || ''));
  return m ? Number.parseFloat(m[1]) : fallback;
};

const alignOf = (value) => ({ center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED, left: AlignmentType.LEFT }[value] || undefined);
const lhOf = (value) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n >= 0.8 && n <= 4 ? n : null;
};

async function preloadImages(content, warnings) {
  const images = new Map();
  const nodes = [];
  const walk = (node) => {
    if (node?.type === 'image') nodes.push(node);
    (node?.content || []).forEach(walk);
  };
  walk(content);
  for (const node of nodes) {
    const src = node.attrs?.src || '';
    if (images.has(src)) continue;
    if (!DATA_IMAGE_RE.test(src)) {
      warnings.add('Une image distante ou non intégrée n’a pas pu être exportée (seules les images intégrées sont exportées).');
      images.set(src, null);
      continue;
    }
    const mime = /^data:image\/(png|jpe?g|webp|gif);base64,/i.exec(src)[1].toLowerCase();
    if (mime === 'webp') {
      warnings.add('Une image WebP n’a pas été exportée : le format WebP n’est pas pris en charge par Word. Convertissez-la en PNG ou JPEG.');
      images.set(src, null);
      continue;
    }
    try {
      const base64 = src.split(',')[1] || '';
      const binary = atob(base64);
      const data = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) data[i] = binary.charCodeAt(i);
      const dims = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ width: img.naturalWidth || 520, height: img.naturalHeight || 360 });
        img.onerror = () => reject(new Error('Image illisible'));
        img.src = src;
      });
      const scale = Math.min(1, 520 / dims.width, 700 / dims.height);
      images.set(src, { data, type: mime === 'jpg' || mime === 'jpeg' ? 'jpg' : mime, width: Math.max(16, Math.round(dims.width * scale)), height: Math.max(16, Math.round(dims.height * scale)) });
    } catch {
      warnings.add('Une image intégrée illisible n’a pas été exportée.');
      images.set(src, null);
    }
  }
  return images;
}

function inlineChildren(content, ctx, defaults = {}) {
  const out = [];
  for (const node of content || []) {
    if (node.type === 'hardBreak') {
      out.push(new TextRun({ text: '', break: 1, font: defaults.font, size: defaults.size }));
      continue;
    }
    if (node.type !== 'text') {
      if (node.type === 'image') ctx.warnings.add('Une image placée dans un paragraphe a été ignorée à l’export DOCX.');
      continue;
    }
    const marks = Object.fromEntries((node.marks || []).map((mark) => [mark.type, mark.attrs || {}]));
    const style = marks.textStyle || {};
    const font = style.fontFamily || defaults.font;
    const sizePt = ptOf(style.fontSize, defaults.sizePt);
    const runOptions = {
      text: node.text || '',
      font,
      size: Math.round(sizePt * PT_TO_HALF_POINTS),
      bold: marks.bold ? true : (defaults.bold || false),
      italics: marks.italic ? true : (defaults.italics || false),
      strike: marks.strike ? true : undefined,
      underline: marks.underline ? { type: UnderlineType.SINGLE } : undefined,
      color: hex(style.color, defaults.color || '1B2624'),
      shading: marks.highlight?.color ? { type: ShadingType.CLEAR, fill: hex(marks.highlight.color, 'FFF2CC'), color: 'auto' } : undefined
    };
    if (marks.link?.href) {
      out.push(new ExternalHyperlink({
        link: String(marks.link.href),
        children: [new TextRun({ ...runOptions, color: runOptions.color === '1B2624' ? '2F6E6A' : runOptions.color, underline: { type: UnderlineType.SINGLE } })]
      }));
    } else {
      out.push(new TextRun(runOptions));
    }
  }
  return out;
}

const HEADING_PT = { 1: 20, 2: 16, 3: 14, 4: 12 };
const HEADING_LEVEL = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3, 4: HeadingLevel.HEADING_4 };

function paragraphBase(ctx, block, extra = {}) {
  const lh = lhOf(block?.attrs?.lineHeight) ?? ctx.settings.lineHeight;
  return {
    alignment: alignOf(block?.attrs?.textAlign),
    spacing: { line: Math.round(lh * 240), lineRule: LineRuleType.AUTO, before: 0, after: Math.round(ctx.settings.paragraphSpacing * PT_TO_TWIPS) },
    ...extra
  };
}

function makeNumberingDefinition(ctx) {
  const levels = [0, 1, 2, 3].map((level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.START,
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } }
  }));
  const reference = `elen-num-${ctx.numbering.length + 1}`;
  ctx.numbering.push({ reference, levels });
  return reference;
}

function listItemParagraphs(item, ctx, listCtx, block, override = {}) {
  const body = { ...block, attrs: { ...(block.attrs || {}), lineHeight: block.attrs?.lineHeight || null } };
  const defaults = { ...ctx.defaults, ...(override.defaults || {}) };
  const base = paragraphBase(ctx, body, {
    ...(listCtx.ordered ? { numbering: { reference: listCtx.ref, level: listCtx.level } } : { bullet: { level: listCtx.level } }),
    indent: override.indentLeft ? { left: override.indentLeft, hanging: override.hanging } : undefined
  });
  if (override.border) base.border = override.border;
  return new Paragraph({ ...base, children: inlineChildren(block.content, ctx, defaults) });
}

function listToDocx(listNode, ctx, level, inherited = {}) {
  const out = [];
  const ordered = listNode.type === 'orderedList';
  const listCtx = ordered
    ? { ordered: true, ref: makeNumberingDefinition(ctx), level: Math.min(3, level) }
    : { ordered: false, level: Math.min(3, level) };
  const defaults = { ...(inherited.defaults || {}) };
  for (const item of listNode.content || []) {
    let first = true;
    for (const child of item.content || []) {
      if (child.type === 'paragraph' && first) {
        const border = inherited.border;
        out.push(listItemParagraphs(item, ctx, listCtx, child, { defaults, border, ...(inherited.indentLeft ? { indentLeft: inherited.indentLeft, hanging: 360 } : {}) }));
        first = false;
      } else if (child.type === 'paragraph') {
        out.push(new Paragraph({
          ...paragraphBase(ctx, child, { indent: { left: 720 * (level + 1), firstLine: inherited.border ? 0 : undefined }, border: inherited.border }),
          children: inlineChildren(child.content, ctx, defaults)
        }));
      } else if (child.type === 'bulletList' || child.type === 'orderedList') {
        out.push(...listToDocx(child, ctx, level + 1, inherited));
        first = false;
      } else {
        out.push(...blocksToDocx([child], ctx));
      }
    }
    if (first) {
      const empty = { type: 'paragraph', content: [], attrs: {} };
      out.push(listItemParagraphs(item, ctx, listCtx, empty, { defaults, border: inherited.border }));
    }
  }
  return out;
}

function blocksToDocx(blocks, ctx, options = {}) {
  const out = [];
  for (const block of blocks || []) {
    switch (block.type) {
      case 'paragraph': {
        const base = paragraphBase(ctx, block, options.listItem || {});
        const runs = inlineChildren(block.content, ctx, { ...ctx.defaults, ...(options.defaults || {}) });
        out.push(new Paragraph({ ...base, children: runs.length ? runs : [new TextRun({ text: '', font: ctx.defaults.font, size: Math.round(ctx.defaults.sizePt * 2) })] }));
        break;
      }
      case 'heading': {
        const level = Math.min(4, Math.max(1, Number(block.attrs?.level) || 1));
        const lh = lhOf(block.attrs?.lineHeight) ?? Math.min(ctx.settings.lineHeight, 1.3);
        const sizePt = HEADING_PT[level];
        out.push(new Paragraph({
          heading: HEADING_LEVEL[level],
          alignment: alignOf(block.attrs?.textAlign),
          spacing: { before: Math.round((level <= 2 ? 12 : 9) * PT_TO_TWIPS), after: Math.round(5 * PT_TO_TWIPS), line: Math.round(lh * 240), lineRule: LineRuleType.AUTO },
          children: inlineChildren(block.content, ctx, { ...ctx.defaults, ...(options.defaults || {}), bold: true, color: '1B2624', sizePt })
        }));
        break;
      }
      case 'bulletList':
      case 'orderedList':
        out.push(...listToDocx(block, ctx, 0, options.listItem ? { defaults: options.defaults } : {}));
        break;
      case 'blockquote': {
        const border = { left: { style: BorderStyle.SINGLE, size: 12, color: 'B24E29', space: 8 } };
        out.push(...blocksToDocx(block.content || [], ctx, { ...options, defaults: { ...(options.defaults || {}), italics: true, color: '3B4845' }, listItem: { indent: { left: 360 } }, border }));
        // Les paragraphes d'une citation doivent porter la bordure : on l'ajoute a posteriori.
        break;
      }
      case 'codeBlock': {
        const text = (block.content || []).map((n) => n.text || '').join('');
        const lines = text.split('\n');
        lines.forEach((line, index) => {
          out.push(new Paragraph({
            spacing: { before: index === 0 ? 60 : 0, after: index === lines.length - 1 ? 120 : 0, line: 260, lineRule: LineRuleType.AUTO },
            shading: { type: ShadingType.CLEAR, fill: 'F2ECE3', color: 'auto' },
            indent: { left: 240, right: 240 },
            children: [new TextRun({ text: line || ' ', font: 'Courier New', size: 20, color: '1B2624' })]
          }));
        });
        break;
      }
      case 'horizontalRule':
        out.push(new Paragraph({ children: [new TextRun({ text: '', size: 4 })], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'C9C2B8', space: 1 } }, spacing: { before: 80, after: 160 } }));
        break;
      case 'pageBreak':
        out.push(new Paragraph({ children: [new DocxPageBreak()], spacing: { before: 0, after: 0 } }));
        break;
      case 'tocBlock': {
        out.push(new Paragraph({ spacing: { before: 80, after: 100 }, children: [new TextRun({ text: 'Sommaire', bold: true, font: ctx.defaults.font, size: Math.round(ctx.defaults.sizePt * 2) + 2, color: '1B2624' })] }));
        for (const entry of block.attrs?.entries || []) {
          out.push(new Paragraph({ indent: { left: Math.max(0, (entry.level - 1)) * 360 }, spacing: { after: 40, line: 280, lineRule: LineRuleType.AUTO }, children: [new TextRun({ text: entry.text, font: ctx.defaults.font, size: Math.round(ctx.defaults.sizePt * 2), bold: entry.level === 1, color: '1B2624' })] }));
        }
        out.push(new Paragraph({ children: [new TextRun({ text: '', size: 8 })], spacing: { after: 80 } }));
        break;
      }
      case 'image': {
        const info = ctx.images.get(block.attrs?.src || '');
        if (!info) break;
        out.push(new Paragraph({
          alignment: alignOf(block.attrs?.textAlign),
          spacing: { before: 100, after: 160 },
          children: [new ImageRun({ type: info.type, data: info.data, transformation: { width: info.width, height: info.height }, altText: { name: block.attrs?.alt || 'Image', description: block.attrs?.alt || '', title: block.attrs?.alt || '' } })]
        }));
        break;
      }
      case 'table': {
        const rows = (block.content || []).map((row) => new DocxTableRow({
          children: (row.content || []).map((cell) => {
            const cellBlocks = cell.content || [];
            let children = cellBlocks.some((child) => child.type === 'table') ? (ctx.warnings.add('Un tableau imbriqué a été aplati à l’export DOCX.'), blocksToDocx(cellBlocks.filter((child) => child.type !== 'table'), ctx)) : blocksToDocx(cellBlocks, ctx);
            if (!children.length) children = [new Paragraph({ text: '' })];
            const isHeader = cell.type === 'tableHeader';
            if (isHeader) children = children.map((child, index) => (index === 0 && child instanceof Paragraph ? child : child));
            return new DocxTableCell({
              children,
              columnSpan: cell.attrs?.colspan > 1 ? cell.attrs.colspan : undefined,
              rowSpan: cell.attrs?.rowspan > 1 ? cell.attrs.rowspan : undefined,
              shading: isHeader ? { type: ShadingType.CLEAR, fill: 'F2ECE3', color: 'auto' } : undefined
            });
          })
        }));
        if (rows.length) out.push(new DocxTable({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
        out.push(new Paragraph({ children: [new TextRun({ text: '', size: 8 })], spacing: { after: 100 } }));
        break;
      }
      default: {
        ctx.warnings.add(`Un élément de type « ${String(block.type).slice(0, 30)} » n’a pas été exporté en DOCX.`);
      }
    }
  }
  return out;
}

function fixBlockquoteBorders(nodes) {
  // docx n'expose pas de moyen simple de modifier après coup : on marque les paragraphes
  // de citation par un attribut border au moment de leur construction.
  return nodes;
}

export async function exportDocx(editorJson, title, settings) {
  const warnings = new Set();
  const images = await preloadImages(editorJson, warnings);
  const ctx = {
    settings,
    warnings,
    images,
    numbering: [],
    defaults: { font: settings.fontFamily, sizePt: settings.fontSize, color: '1B2624' }
  };

  // Les citations : on reconstruit leurs paragraphes avec une bordure gauche.
  const buildBlocks = (blocks) => {
    const out = [];
    for (const block of blocks || []) {
      if (block.type === 'blockquote') {
        for (const child of block.content || []) {
          if (child.type === 'paragraph' || child.type === 'heading') {
            out.push(new Paragraph({
              ...paragraphBase(ctx, child, { indent: { left: 360 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'B24E29', space: 8 } } }),
              children: inlineChildren(child.content, ctx, { ...ctx.defaults, italics: true, color: '3B4845' })
            }));
          } else {
            out.push(...blocksToDocx([child], ctx));
          }
        }
      } else {
        out.push(...blocksToDocx([block], ctx));
      }
    }
    return out;
  };

  const children = buildBlocks(editorJson.content || []);
  if (!children.length) children.push(new Paragraph({ text: '' }));

  const mm = (value) => convertMillimetersToTwip(Number(value) || 0);
  const landscape = settings.orientation === 'landscape';
  const headerText = settings.header?.enabled && settings.header.text ? settings.header.text : '';
  const footerEnabled = Boolean(settings.footer?.enabled && (settings.footer.text || settings.footer.pageNumbers));

  // docx attend `headers` / `footers` au niveau de la section (pas dans `properties`).
  const section = {
    properties: {
      page: {
        size: { width: convertMillimetersToTwip(210), height: convertMillimetersToTwip(297), orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
        margin: { top: mm(settings.margins.top), right: mm(settings.margins.right), bottom: mm(settings.margins.bottom), left: mm(settings.margins.left), header: mm(10), footer: mm(10) }
      }
    },
    ...(headerText ? { headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: headerText, font: settings.fontFamily, size: 18, color: '6F7B77' })] })] }) } } : {}),
    ...(footerEnabled ? {
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({
              font: settings.fontFamily,
              size: 18,
              color: '6F7B77',
              children: [
                ...(settings.footer.text ? [`${settings.footer.text}${settings.footer.pageNumbers ? '   —   ' : ''}`] : []),
                ...(settings.footer.pageNumbers ? ['Page ', PageNumber.CURRENT, ' sur ', PageNumber.TOTAL_PAGES] : [])
              ]
            })]
          })]
        })
      }
    } : {}),
    children
  };

  const doc = new Document({
    creator: 'Elen Docs',
    title: title || 'Document',
    description: 'Document exporté depuis Elen Docs',
    styles: {
      default: {
        document: {
          run: { font: settings.fontFamily, size: Math.round(settings.fontSize * 2), color: '1B2624' },
          paragraph: { spacing: { after: Math.round(settings.paragraphSpacing * PT_TO_TWIPS), line: Math.round(settings.lineHeight * 240), lineRule: LineRuleType.AUTO } }
        }
      }
    },
    numbering: { config: ctx.numbering },
    sections: [section]
  });
  const blob = await Packer.toBlob(doc);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, warnings: [...warnings] };
}

/* --------------------------- Import DOCX (mammoth) ------------------------ */
export async function importDocxBytes(bytes) {
  const warnings = [];
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let result;
  try {
    result = await mammoth.convertToHtml({ arrayBuffer }, {
      styleMap: [
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='Subtitle'] => h2:fresh",
        "p[style-name='Titre'] => h1:fresh",
        "p[style-name='Sous-titre'] => h2:fresh",
        "p[style-name='Heading 1'] => h1:fresh",
        "p[style-name='Titre 1'] => h1:fresh",
        "p[style-name='Heading 2'] => h2:fresh",
        "p[style-name='Titre 2'] => h2:fresh",
        "p[style-name='Heading 3'] => h3:fresh",
        "p[style-name='Titre 3'] => h3:fresh",
        "p[style-name='Heading 4'] => h4:fresh",
        "p[style-name='Titre 4'] => h4:fresh",
        "p[style-name='Heading 5'] => h4:fresh",
        "p[style-name='Titre 5'] => h4:fresh",
        "p[style-name='Heading 6'] => h4:fresh",
        "p[style-name='Titre 6'] => h4:fresh"
      ],
      convertImage: mammoth.images.imgElement(async (image) => {
        const contentType = String(image.contentType || '').toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'].includes(contentType)) {
          warnings.push(`Une image au format non pris en charge (${contentType || 'inconnu'}) a été remplacée par un espace vide.`);
          return { src: PIXEL_TRANSPARENT, alt: 'Image non prise en charge' };
        }
        const base64 = await image.read('base64');
        if (base64.length > MAX_EMBEDDED_IMAGE_B64) {
          warnings.push('Une image trop volumineuse (plus de 2 Mo environ) a été remplacée par un espace vide.');
          return { src: PIXEL_TRANSPARENT, alt: 'Image trop volumineuse' };
        }
        return { src: `data:${contentType === 'image/jpg' ? 'image/jpeg' : contentType};base64,${base64}` };
      })
    });
  } catch (error) {
    throw new Error('Ce fichier DOCX n’a pas pu être lu (fichier endommagé, protégé par mot de passe ou différent d’un .docx).');
  }
  const messages = [...new Set((result.messages || []).map((m) => String(m.message || '').trim()).filter(Boolean))];
  // Filtre les images non intégrables (format ou taille) produits par mammoth.
  const parsed = new DOMParser().parseFromString(`<body>${result.value || ''}</body>`, 'text/html');
  let droppedImages = 0;
  for (const img of [...parsed.querySelectorAll('img')]) {
    const src = img.getAttribute('src') || '';
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(src) || src.length > 3_600_000) {
      droppedImages += 1;
      img.remove();
    }
  }
  if (droppedImages) warnings.push(`${droppedImages} image(s) n’ont pas pu être conservées (format non pris en charge ou trop volumineuses).`);
  for (const img of parsed.querySelectorAll('img')) {
    if (!['png', 'jpeg', 'webp', 'gif'].includes((/^data:image\/([a-z]+)/i.exec(img.getAttribute('src') || '') || [])[1]?.toLowerCase())) img.remove();
  }
  let content;
  try {
    content = generateJSON(parsed.body.innerHTML, editorExtensions);
  } catch {
    content = { type: 'doc', content: [{ type: 'paragraph' }] };
    warnings.push('Le contenu converti n’a pas pu être chargé ; le document importé est vide.');
  }
  return { content, messages, warnings };
}
