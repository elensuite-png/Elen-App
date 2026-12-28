/* Import / export : TXT, DOCX (docx + mammoth), aperçu paginé A4 et export PDF
   via Paged.js et la boîte d'impression du navigateur / de WebView2. */
import { generateHTML } from '@tiptap/core';
import { editorExtensions } from '../editor/extensions.js';
import { isDesktop, nativeSaveFile, nativeOpenFile } from './desktop.js';
import { el, icon, openModal } from './ui.js';

export const MAX_IMPORT_BYTES = 15 * 1024 * 1024;


/* ----------------------------- Enregistrement ----------------------------- */
export async function saveBytes(bytes, filename, mime, filters = []) {
  if (isDesktop) {
    const path = await nativeSaveFile(filename, bytes, filters);
    return path ? { saved: true, path } : { saved: false, cancelled: true };
  }
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { saved: true };
}

export async function pickFile(filters, accept) {
  if (isDesktop) return nativeOpenFile(filters);
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;
    document.body.appendChild(input);
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return finish(null);
      if (file.size > MAX_IMPORT_BYTES) {
        finish({ error: `Fichier trop volumineux (${(file.size / 1024 / 1024).toFixed(1)} Mo). Limite : 15 Mo.` });
        return;
      }
      finish({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
    });
    input.addEventListener('cancel', () => finish(null));
    input.click();
  });
}

export function safeFilename(title, ext) {
  const base = String(title || 'document').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
  return `${base}.${ext}`;
}

/* --------------------------------- TXT ----------------------------------- */
export function toPlainText(content) {
  const lines = [];
  const inlineText = (node) => {
    if (!node) return '';
    if (node.type === 'text') return node.text || '';
    if (node.type === 'hardBreak') return '\n';
    return (node.content || []).map(inlineText).join('');
  };
  const walkBlocks = (blocks, indent = '') => {
    for (const block of blocks || []) {
      switch (block.type) {
        case 'heading':
        case 'paragraph':
          lines.push(indent + inlineText(block).trimEnd());
          break;
        case 'bulletList':
          for (const item of block.content || []) {
            const parts = item.content || [];
            parts.forEach((child, index) => {
              if (child.type === 'paragraph') lines.push(`${indent}- ${inlineText(child).trim()}`);
              else if (child.type === 'bulletList' || child.type === 'orderedList') walkBlocks([child], `${indent}  `);
              else walkBlocks([child], index === 0 ? `${indent}- ` : `${indent}  `);
            });
          }
          break;
        case 'orderedList': {
          let n = Number(block.attrs?.start || 1) || 1;
          for (const item of block.content || []) {
            for (const child of item.content || []) {
              if (child.type === 'paragraph') { lines.push(`${indent}${n}. ${inlineText(child).trim()}`); n += 1; }
              else if (child.type === 'bulletList' || child.type === 'orderedList') walkBlocks([child], `${indent}  `);
            }
          }
          break;
        }
        case 'blockquote':
          for (const child of block.content || []) walkBlocks([child], `${indent}> `);
          break;
        case 'codeBlock':
          lines.push((block.content || []).map((n) => n.text || '').join(''));
          break;
        case 'table':
          for (const row of block.content || []) {
            const cells = (row.content || []).map((cell) => (cell.content || []).map((child) => inlineText(child)).join(' ').replace(/\s+/g, ' ').trim());
            lines.push(cells.join(' | '));
          }
          break;
        case 'tocBlock':
          lines.push('Sommaire');
          for (const entry of block.attrs?.entries || []) lines.push(`${'  '.repeat(Math.max(0, entry.level - 1))}- ${entry.text}`);
          break;
        case 'pageBreak':
          lines.push('\n— saut de page —\n');
          break;
        case 'image':
          lines.push(`[Image${block.attrs?.alt ? ` : ${block.attrs.alt}` : ''}]`);
          break;
        default:
          if (Array.isArray(block.content)) walkBlocks(block.content, indent);
      }
      if (block.type === 'paragraph' || block.type === 'heading' || block.type === 'blockquote' || block.type === 'codeBlock' || block.type === 'table' || block.type === 'tocBlock') lines.push('');
    }
  };
  walkBlocks(content?.content || []);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function exportTxt(editor, title) {
  const text = toPlainText(editor.getJSON());
  return saveBytes(new TextEncoder().encode(text), safeFilename(title, 'txt'), 'text/plain;charset=utf-8', [{ name: 'Texte', extensions: ['txt'] }]);
}

export function importTxtBytes(bytes) {
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  if (text.length > 2_000_000) throw new Error('Fichier texte trop volumineux (2 000 000 caractères maximum).');
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/\s+$/g, ''));
  const content = [];
  let buffer = [];
  const flush = () => {
    if (buffer.length) {
      content.push({ type: 'paragraph', content: [{ type: 'text', text: buffer.join(' ') }] });
      buffer = [];
    }
  };
  for (const line of lines) {
    if (!line.trim()) flush();
    else buffer.push(line.trim());
  }
  flush();
  return { content: { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] } };
}

/* --------------------------------- DOCX ---------------------------------- */
/* L'implémentation (docx, mammoth) est chargée à la demande dans office.js. */
export let officeModule = null;
export async function loadOffice() {
  if (!officeModule) officeModule = await import('./office.js');
  return officeModule;
}

export async function exportDocx(editorJson, title, settings) {
  const mod = await loadOffice();
  return mod.exportDocx(editorJson, title, settings);
}

export async function importDocxBytes(bytes) {
  const mod = await loadOffice();
  return mod.importDocxBytes(bytes);
}

/* ------------------------ Aperçu paginé A4 + PDF (Paged.js) ---------------- */
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cssString = (value) => `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;

export function buildPrintHtml(editorJson, settings, options = {}) {
  const bodyHtml = generateHTML(editorJson, editorExtensions);
  const margins = settings.margins || { top: 20, right: 20, bottom: 20, left: 20 };
  const fontFamily = settings.fontFamily === 'Satoshi' ? '"Satoshi", "Segoe UI", sans-serif' : `"${settings.fontFamily}", serif`;
  const fontStack = ['Arial', 'Courier New', 'Georgia', 'Times New Roman'].includes(settings.fontFamily) ? `"${settings.fontFamily}", sans-serif` : fontFamily;
  const pageSize = `${settings.orientation === 'landscape' ? 'A4 landscape' : 'A4 portrait'}`;
  const fontBase = options.fontBase || `${location.origin}/fonts/`;
  const vendorSrc = options.vendorSrc || `${location.origin}/vendor/paged.polyfill.min.js`;
  const configSrc = options.configSrc || `${location.origin}/vendor/paged-config.js`;

  const marginBoxes = [];
  if (settings.header?.enabled && settings.header.text) {
    marginBoxes.push(`@top-center { content: ${cssString(settings.header.text)}; font-family: "Satoshi", "Segoe UI", sans-serif; font-size: 8.5pt; color: #6f7b77; vertical-align: bottom; padding-bottom: 4mm; }`);
  }
  if (settings.footer?.enabled) {
    if (settings.footer.text && settings.footer.pageNumbers) marginBoxes.push(`@bottom-left { content: ${cssString(settings.footer.text)}; font-family: "Satoshi", "Segoe UI", sans-serif; font-size: 8.5pt; color: #6f7b77; vertical-align: top; padding-top: 4mm; }`);
    else if (settings.footer.text) marginBoxes.push(`@bottom-center { content: ${cssString(settings.footer.text)}; font-family: "Satoshi", "Segoe UI", sans-serif; font-size: 8.5pt; color: #6f7b77; vertical-align: top; padding-top: 4mm; }`);
    if (settings.footer.pageNumbers) marginBoxes.push(`@bottom-center { content: "Page " counter(page) " sur " counter(pages); font-family: "Satoshi", "Segoe UI", sans-serif; font-size: 8.5pt; color: #6f7b77; vertical-align: top; padding-top: 4mm; }`);
  }

  const css = `
    @font-face { font-family: "Satoshi"; src: url("${fontBase}satoshi-400.woff2") format("woff2"); font-weight: 400; font-style: normal; }
    @font-face { font-family: "Satoshi"; src: url("${fontBase}satoshi-700.woff2") format("woff2"); font-weight: 700; font-style: normal; }
    @font-face { font-family: "Satoshi"; src: url("${fontBase}satoshi-400-italic.woff2") format("woff2"); font-weight: 400; font-style: italic; }
    @font-face { font-family: "Satoshi"; src: url("${fontBase}satoshi-500.woff2") format("woff2"); font-weight: 500; font-style: normal; }
    @page { size: ${pageSize}; margin: ${margins.top}mm ${margins.right}mm ${margins.bottom}mm ${margins.left}mm; ${marginBoxes.join('\n')} }
    html, body { margin: 0; padding: 0; background: #ffffff; color: #1b2624; }
    body { font-family: ${fontStack}; font-size: ${settings.fontSize}pt; line-height: ${settings.lineHeight}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    p { margin: 0 0 ${settings.paragraphSpacing}pt; orphans: 2; widows: 2; }
    h1, h2, h3, h4 { font-family: ${fontStack}; font-weight: 700; line-height: 1.22; letter-spacing: -0.01em; color: #1b2624; break-after: avoid; page-break-after: avoid; }
    h1 { font-size: 2em; margin: 0.8em 0 0.4em; }
    h2 { font-size: 1.55em; margin: 0.85em 0 0.4em; }
    h3 { font-size: 1.25em; margin: 0.9em 0 0.35em; }
    h4 { font-size: 1.08em; margin: 0.9em 0 0.3em; }
    h1:first-child, h2:first-child, h3:first-child, p:first-child { margin-top: 0; }
    ul, ol { margin: 0 0 ${settings.paragraphSpacing}pt; padding-left: 1.5em; }
    li { margin: 0 0 0.12em; }
    li p { margin: 0 0 0.2em; }
    blockquote { margin: 0 0 ${settings.paragraphSpacing}pt; padding-left: 12px; border-left: 3px solid #b24e29; color: #3b4845; font-style: italic; }
    blockquote p:last-child { margin-bottom: 0; }
    pre { margin: 0 0 ${settings.paragraphSpacing}pt; padding: 8px 10px; background: #f2ece3; border-radius: 6px; font-family: "Courier New", monospace; font-size: 0.88em; white-space: pre-wrap; break-inside: avoid; }
    code { font-family: "Courier New", monospace; font-size: 0.9em; background: #f2ece3; padding: 0 3px; border-radius: 3px; }
    pre code { background: none; padding: 0; }
    a { color: #2f6e6a; text-decoration: underline; }
    mark { color: inherit; padding: 0 1px; border-radius: 2px; }
    img { max-width: 100%; height: auto; display: block; margin: 8px 0; break-inside: avoid; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 0 0 ${settings.paragraphSpacing}pt; }
    th, td { border: 1px solid #c9c2b8; padding: 5px 7px; vertical-align: top; text-align: left; overflow-wrap: break-word; }
    th { background: #f2ece3; font-weight: 700; }
    tr { break-inside: avoid; }
    th p, td p { margin: 0 0 3px; }
    th p:last-child, td p:last-child { margin-bottom: 0; }
    hr { border: none; border-top: 1px solid #c9c2b8; margin: 1em 0; }
    .page-break, [data-page-break] { break-after: page; page-break-after: always; height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: none !important; display: block !important; }
    .toc-block, [data-toc] { margin: 0 0 ${settings.paragraphSpacing}pt; padding: 8px 12px; border: 1px solid #d9d1c6; border-radius: 6px; break-inside: avoid; }
    .toc-title { font-weight: 700; margin-bottom: 3px; }
    .toc-entry { padding: 1px 0; }
    .toc-level-1 { font-weight: 700; }
    .toc-level-2 { padding-left: 1.2em; }
    .toc-level-3 { padding-left: 2.4em; }
    .toc-level-4 { padding-left: 3.6em; }
    .toc-empty { color: #6f7b77; font-style: italic; }
  `;

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>${esc(options.title || 'Aperçu')}</title>
<style>${css}</style>
<script src="${esc(configSrc)}"></script>
<script src="${esc(vendorSrc)}"></script>
</head>
<body>
<div class="print-doc">${bodyHtml}</div>
</body>
</html>`;
}

export function openPrintPreview({ editor, title, settings }) {
  const html = buildPrintHtml(editor.getJSON(), settings, { title });
  const frame = el('iframe', { class: 'print-frame', title: 'Aperçu avant impression', sandbox: 'allow-scripts allow-same-origin allow-modals' });
  const status = el('div', { class: 'print-status', text: 'Mise en page A4 en cours…', role: 'status' });
  const printBtn = el('button', { class: 'btn btn-primary', type: 'button', disabled: true, html: `${icon('printer')}<span>Imprimer / Enregistrer en PDF</span>` });
  let ready = false;
  let cancelled = false;
  let timer = null;

  const triggerPrint = () => {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch {
      status.textContent = 'Impression indisponible dans cet environnement. Utilisez Exporter en DOCX puis imprimez depuis Word.';
    }
  };
  printBtn.addEventListener('click', triggerPrint);

  const modal = openModal({
    title: 'Aperçu et export PDF',
    size: 'modal-xl',
    body: [status, frame],
    footer: [
      el('span', { class: 'modal-wide-copy', style: 'flex:1;font-size:12.5px;margin:0', text: 'Le PDF est produit par la boîte d’impression : choisissez « Enregistrer au format PDF » (ou « Microsoft Print to PDF »).' }),
      el('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => modal.close() }),
      printBtn
    ],
    onClose: () => { cancelled = true; if (timer) clearInterval(timer); try { frame.srcdoc = ''; } catch { /* ignore */ } }
  });
  modal.bodyEl.style.padding = '0';
  modal.bodyEl.style.display = 'flex';
  modal.bodyEl.style.flexDirection = 'column';
  modal.bodyEl.style.overflow = 'hidden';

  frame.addEventListener('load', () => {
    const started = Date.now();
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (cancelled) return clearInterval(timer);
      let doc = null;
      try { doc = frame.contentDocument; } catch { /* accès refusé */ }
      const flag = doc?.documentElement?.getAttribute('data-paged');
      const pages = doc ? doc.querySelectorAll('.pagedjs_page').length : 0;
      if (flag === 'ready' || pages > 0) {
        clearInterval(timer);
        ready = true;
        printBtn.disabled = false;
        const total = pages || doc.querySelectorAll('.pagedjs_page').length;
        status.textContent = `Aperçu paginé prêt${total ? ` — ${total} page${total > 1 ? 's' : ''} A4` : ''}. Vérifiez la mise en page puis imprimez ou enregistrez en PDF.`;
      } else if (Date.now() - started > 20000) {
        clearInterval(timer);
        printBtn.disabled = false;
        status.textContent = 'La pagination automatique prend plus de temps que prévu. L’impression reste possible, ou utilisez l’export DOCX.';
      }
    }, 150);
  });
  frame.srcdoc = html;
  return modal;
}

export { isDesktop };
