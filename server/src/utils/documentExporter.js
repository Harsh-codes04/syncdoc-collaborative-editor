import { AstValidationError, countBlocks } from './astValidator.js';
import { astToMarkdown } from './markdownAstMapper.js';
import { sanitizeCodeText, sanitizePlainText } from './sanitizer.js';

export const SUPPORTED_EXPORT_FORMATS = new Set(['html', 'pdf', 'markdown']);

export const SUPPORTED_PDF_PAGE_SIZES = {
  letter: { width: 612, height: 792 },
  a4: { width: 595, height: 842 },
};

const DEFAULT_EXPORT_OPTIONS = {
  pageSize: 'letter',
  includeToc: true,
  includeMetadata: true,
  includeStats: false,
};

export function normalizeExportOptions(options = {}) {
  if (!options || typeof options !== 'object') {
    return { ...DEFAULT_EXPORT_OPTIONS };
  }

  const rawPageSize =
    options.pageSize !== undefined
      ? String(options.pageSize).trim().toLowerCase()
      : DEFAULT_EXPORT_OPTIONS.pageSize;
  if (!Object.hasOwn(SUPPORTED_PDF_PAGE_SIZES, rawPageSize)) {
    throw new AstValidationError(
      `Unsupported PDF pageSize "${options.pageSize}". Expected one of: letter, a4`
    );
  }

  return {
    pageSize: rawPageSize,
    includeToc:
      options.includeToc === undefined
        ? DEFAULT_EXPORT_OPTIONS.includeToc
        : Boolean(options.includeToc),
    includeMetadata:
      options.includeMetadata === undefined
        ? DEFAULT_EXPORT_OPTIONS.includeMetadata
        : Boolean(options.includeMetadata),
    includeStats:
      options.includeStats === undefined
        ? DEFAULT_EXPORT_OPTIONS.includeStats
        : Boolean(options.includeStats),
  };
}

function countWords(text) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * Computes structural, word, character, and reading-time statistics across a nested AST.
 */
export function computeDocumentStats(rootBlocks = []) {
  const byType = {};
  let blockCount = 0;
  let wordCount = 0;
  let characterCount = 0;
  const visited = new WeakSet();

  function walk(nodes) {
    if (!Array.isArray(nodes) || visited.has(nodes)) return;
    visited.add(nodes);
    try {
      for (const node of nodes) {
        if (!node || typeof node !== 'object' || visited.has(node)) continue;
        visited.add(node);
        try {
          blockCount += 1;
          const typeKey = typeof node.type === 'string' ? node.type : 'paragraph';
          byType[typeKey] = (byType[typeKey] || 0) + 1;

          const text =
            typeKey === 'code'
              ? sanitizeCodeText(node.content)
              : sanitizePlainText(node.content);
          wordCount += countWords(text);
          characterCount += text.length;

          if (Array.isArray(node.children) && node.children.length > 0) {
            walk(node.children);
          }
        } finally {
          visited.delete(node);
        }
      }
    } finally {
      visited.delete(nodes);
    }
  }

  walk(rootBlocks);
  const readingTimeMinutes = wordCount > 0 ? Math.max(1, Math.ceil(wordCount / 200)) : 0;

  return {
    blockCount,
    wordCount,
    characterCount,
    readingTimeMinutes,
    byType,
  };
}

function formatStatsSummary(stats) {
  const parts = [`${stats.wordCount} ${stats.wordCount === 1 ? 'word' : 'words'}`];
  if (stats.readingTimeMinutes > 0) {
    parts.push(`~${stats.readingTimeMinutes} min read`);
  }
  const codeCount = stats.byType?.code || 0;
  if (codeCount > 0) {
    parts.push(`${codeCount} code ${codeCount === 1 ? 'block' : 'blocks'}`);
  }
  return parts;
}

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char]);
}

function normalizeSingleLineText(value) {
  return sanitizePlainText(value).replace(/\s+/g, ' ').trim();
}

/**
 * Renders inline Markdown (`code`, **bold**, *italic*) on already HTML-escaped text.
 * Code spans are tokenized first so emphasis markers inside backticks remain literal.
 */
function renderInlineMarkdownHtml(escapedText) {
  const codeTokens = [];
  const withPlaceholders = String(escapedText ?? '').replace(
    /`([^`\n]+)`/g,
    (_match, code) => {
      const token = `\uE000CODE${codeTokens.length}\uE001`;
      codeTokens.push(`<code>${code}</code>`);
      return token;
    }
  );

  const formatted = withPlaceholders
    .replace(/\*\*([^\n*][^\n]*?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^\n*]+?)\*(?=[^*\w]|$)/g, '$1<em>$2</em>');

  return formatted.replace(/\uE000CODE(\d+)\uE001/g, (_match, idx) => codeTokens[Number(idx)] ?? '');
}

function formatHtmlMultilineText(value) {
  const escaped = escapeHtml(sanitizePlainText(value).trim())
    .replace(/\r\n?/g, '\n');
  return renderInlineMarkdownHtml(escaped).replace(/\n/g, '<br />\n');
}

function sanitizeCodeLanguage(rawLanguage, fallback = 'text') {
  const trimmed = typeof rawLanguage === 'string' ? rawLanguage.trim() : '';
  return /^[a-z0-9_-]{1,32}$/i.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function sanitizeExportFilename(title, extension) {
  const cleanTitle = sanitizePlainText(title)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  const base = cleanTitle || 'syncdoc-export';
  const safeExt = String(extension || 'txt').replace(/[^a-z0-9]/gi, '');
  return `${base}.${safeExt}`;
}

function createHeadingAnchorId(text, usedAnchors) {
  const base = sanitizePlainText(text)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'section';
  let candidate = `sec-${base}`;
  let suffix = 2;
  while (usedAnchors.has(candidate)) {
    candidate = `sec-${base}-${suffix}`;
    suffix += 1;
  }
  usedAnchors.add(candidate);
  return candidate;
}

function renderHtmlChildren(children, depth, tocEntries, usedAnchors) {
  if (!Array.isArray(children) || children.length === 0) return '';
  return astNodesToHtml(children, depth + 1, tocEntries, usedAnchors);
}

export function astNodesToHtml(blocks = [], depth = 0, tocEntries = null, usedAnchors = null) {
  if (!Array.isArray(blocks) || blocks.length === 0) return '';

  const parts = [];

  for (const node of blocks) {
    if (!node || typeof node !== 'object') continue;

    if (node.type === 'heading') {
      const level = [1, 2, 3].includes(node.attributes?.level) ? node.attributes.level : 1;
      const cleanText = normalizeSingleLineText(node.content);
      const text = escapeHtml(cleanText);
      const nested = renderHtmlChildren(node.children, depth, tocEntries, usedAnchors);
      if (Array.isArray(tocEntries) && usedAnchors) {
        const anchorId = createHeadingAnchorId(cleanText, usedAnchors);
        tocEntries.push({
          id: anchorId,
          level,
          text: cleanText || 'Untitled Section',
        });
        parts.push(
          `<span id="${anchorId}" class="toc-anchor" aria-hidden="true"></span><h${level}>${text}</h${level}>`
        );
      } else {
        parts.push(`<h${level}>${text}</h${level}>`);
      }
      if (nested) {
        parts.push(`<div class="nested-children">${nested}</div>`);
      }
      continue;
    }

    if (node.type === 'code') {
      const safeLang = sanitizeCodeLanguage(node.attributes?.language, 'text');
      const safeCode = escapeHtml(sanitizeCodeText(node.content));
      parts.push(
        `<figure class="code-block"><figcaption>${escapeHtml(safeLang)}</figcaption><pre><code class="language-${safeLang}">${safeCode}</code></pre></figure>`
      );
      continue;
    }

    if (node.type === 'callout') {
      const text = formatHtmlMultilineText(node.content);
      const nested = renderHtmlChildren(node.children, depth, tocEntries, usedAnchors);
      const lead = text || !nested ? `<p class="callout-lead">${text}</p>` : '';
      parts.push(`<aside class="callout" role="note">${lead}${nested}</aside>`);
      continue;
    }

    if (node.type === 'quote') {
      const text = formatHtmlMultilineText(node.content);
      const nested = renderHtmlChildren(node.children, depth, tocEntries, usedAnchors);
      const lead = text || !nested ? `<p>${text}</p>` : '';
      parts.push(`<blockquote>${lead}${nested}</blockquote>`);
      continue;
    }

    if (node.type === 'list') {
      const itemsHtml = renderHtmlChildren(node.children, depth, tocEntries, usedAnchors);
      parts.push(`<ul>${itemsHtml}</ul>`);
      continue;
    }

    if (node.type === 'list-item') {
      const text = formatHtmlMultilineText(node.content);
      const nested = renderHtmlChildren(node.children, depth, tocEntries, usedAnchors);
      parts.push(`<li><span>${text}</span>${nested}</li>`);
      continue;
    }

    const text = formatHtmlMultilineText(node.content);
    const nested = renderHtmlChildren(node.children, depth, tocEntries, usedAnchors);
    if (text || !nested) {
      parts.push(`<p>${text}</p>`);
    }
    if (nested) {
      parts.push(`<div class="nested-children">${nested}</div>`);
    }
  }

  return parts.join('\n');
}

function renderHtmlToc(tocEntries = []) {
  if (!Array.isArray(tocEntries) || tocEntries.length < 2) return '';
  const items = tocEntries
    .map(
      (entry) =>
        `<li class="toc-item toc-level-${entry.level}"><a href="#${entry.id}">${escapeHtml(entry.text)}</a></li>`
    )
    .join('\n      ');
  return `    <nav class="doc-toc" aria-label="Table of contents">
      <p class="toc-title">Contents</p>
      <ol class="toc-list">
      ${items}
      </ol>
    </nav>\n`;
}

export function astToHtmlDocument(document = {}, options = {}) {
  const normalizedOptions = normalizeExportOptions(options);
  const title = escapeHtml(
    normalizeSingleLineText(document.title) || 'Untitled Technical Spec'
  );
  const owner = escapeHtml(normalizeSingleLineText(document.owner) || 'Anonymous');
  const version = Number.isInteger(document.version) && document.version > 0 ? document.version : 1;
  const visibility = document.visibility === 'private' ? 'private' : 'workspace';
  const rootBlocks = Array.isArray(document.rootBlocks) ? document.rootBlocks : [];
  const stats = computeDocumentStats(rootBlocks);
  const blockTotal = countBlocks(rootBlocks);
  const tocEntries = normalizedOptions.includeToc ? [] : null;
  const bodyHtml = astNodesToHtml(rootBlocks, 0, tocEntries, tocEntries ? new Set() : null);
  const tocHtml = normalizedOptions.includeToc ? renderHtmlToc(tocEntries) : '';
  const robotsMeta =
    visibility === 'private'
      ? '\n  <meta name="robots" content="noindex, nofollow" />'
      : '';
  const subtitleHtml = normalizedOptions.includeMetadata
    ? `\n      <p class="doc-subtitle">Owner: ${owner} &middot; Version ${version} &middot; Visibility: ${visibility}</p>`
    : '';
  const statsHtml = normalizedOptions.includeStats
    ? `\n      <p class="doc-stats">${escapeHtml(formatStatsSummary(stats).join(' · '))}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';" />${robotsMeta}
  <title>${title}</title>
  <style>
    :root { color-scheme: light; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
      line-height: 1.65;
      margin: 0;
      padding: 2.5rem 1.5rem;
    }
    main {
      max-width: 820px;
      margin: 0 auto;
    }
    header.doc-meta {
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 1rem;
      margin-bottom: 2rem;
    }
    header.doc-meta h1.doc-title {
      margin: 0 0 0.4rem;
      font-size: 2rem;
      line-height: 1.25;
      color: #0f172a;
    }
    .doc-subtitle {
      margin: 0;
      font-size: 0.875rem;
      color: #475569;
    }
    .doc-stats {
      margin: 0.35rem 0 0;
      font-size: 0.8rem;
      color: #64748b;
    }
    p code, li code, aside.callout code, blockquote code {
      padding: 0.1rem 0.32rem;
      border-radius: 0.25rem;
      background: #f1f5f9;
      color: #0f172a;
      font-size: 0.875em;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    h1, h2, h3 { color: #0f172a; margin: 1.5rem 0 0.6rem; line-height: 1.3; }
    h1 { font-size: 1.75rem; }
    h2 { font-size: 1.35rem; }
    h3 { font-size: 1.125rem; }
    p { margin: 0.65rem 0; color: #1e293b; }
    ul { margin: 0.75rem 0; padding-left: 1.5rem; }
    li { margin: 0.3rem 0; }
    .nested-children {
      margin: 0.5rem 0 0.75rem 1rem;
      padding-left: 1rem;
      border-left: 2px solid #e2e8f0;
    }
    aside.callout {
      margin: 1rem 0;
      padding: 0.9rem 1.1rem;
      border-left: 4px solid #4f46e5;
      background: #eef2ff;
      border-radius: 0.45rem;
    }
    aside.callout .callout-lead {
      margin: 0;
      font-weight: 600;
      color: #1e1b4b;
    }
    blockquote {
      margin: 1rem 0;
      padding: 0.75rem 1rem;
      border-left: 4px solid #94a3b8;
      background: #f8fafc;
      color: #334155;
      font-style: italic;
    }
    figure.code-block {
      margin: 1rem 0;
      border: 1px solid #1e293b;
      border-radius: 0.5rem;
      overflow: hidden;
      background: #0f172a;
      color: #f8fafc;
    }
    figure.code-block figcaption {
      padding: 0.35rem 0.85rem;
      font-size: 0.75rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      background: #020617;
      color: #cbd5e1;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    figure.code-block pre {
      margin: 0;
      padding: 0.9rem 1rem;
      overflow-x: auto;
      font-size: 0.875rem;
      line-height: 1.55;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    footer.doc-footer {
      margin-top: 2.5rem;
      padding-top: 0.9rem;
      border-top: 1px solid #e2e8f0;
      font-size: 0.78rem;
      color: #64748b;
    }
    .doc-toc {
      margin: 0 0 2rem;
      padding: 0.9rem 1.15rem;
      border: 1px solid #e2e8f0;
      border-radius: 0.45rem;
      background: #f8fafc;
    }
    .toc-title {
      margin: 0 0 0.5rem;
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #475569;
    }
    .toc-list {
      margin: 0;
      padding-left: 1.25rem;
      font-size: 0.9rem;
    }
    .toc-item { margin: 0.25rem 0; }
    .toc-level-2 { margin-left: 1rem; }
    .toc-level-3 { margin-left: 2rem; }
    .toc-item a { color: #1e40af; text-decoration: none; }
    .toc-item a:hover { text-decoration: underline; }
    .toc-anchor { display: block; scroll-margin-top: 1.5rem; }
    @media print {
      body { padding: 0; }
      figure.code-block, aside.callout, blockquote, .doc-toc { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main>
    <header class="doc-meta">
      <h1 class="doc-title">${title}</h1>${subtitleHtml}${statsHtml}
    </header>
${tocHtml}    <article class="doc-body">
${bodyHtml || '<p>(Empty document)</p>'}
    </article>
    <footer class="doc-footer">SyncDoc AST Export &middot; ${blockTotal} ${blockTotal === 1 ? 'block' : 'blocks'} &middot; Version ${version}</footer>
  </main>
</body>
</html>`;
}

function normalizePdfText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/\t/g, '  ')
    .replace(/[^\x20-\x7E\n]/g, '?');
}

function toSingleLinePdfText(value) {
  return normalizePdfText(value).replace(/\s+/g, ' ').trim();
}

function escapePdfString(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

function wrapTextLines(text, maxChars) {
  const safeMax = Math.max(16, maxChars);
  const paragraphs = normalizePdfText(text).split('\n');
  const lines = [];

  for (const rawPara of paragraphs) {
    const trimmed = rawPara.trimEnd();
    if (!trimmed) {
      lines.push('');
      continue;
    }

    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (!current) {
        if (word.length <= safeMax) {
          current = word;
        } else {
          for (let i = 0; i < word.length; i += safeMax) {
            lines.push(word.slice(i, i + safeMax));
          }
        }
        continue;
      }

      if (current.length + 1 + word.length <= safeMax) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        if (word.length <= safeMax) {
          current = word;
        } else {
          current = '';
          for (let i = 0; i < word.length; i += safeMax) {
            const slice = word.slice(i, i + safeMax);
            if (slice.length === safeMax && i + safeMax < word.length) {
              lines.push(slice);
            } else {
              current = slice;
            }
          }
        }
      }
    }
    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function wrapCodeLines(text, maxChars) {
  const safeMax = Math.max(20, maxChars);
  const rawLines = normalizePdfText(text).split('\n');
  const result = [];
  for (const rawLine of rawLines) {
    if (rawLine.length <= safeMax) {
      result.push(rawLine);
    } else {
      for (let i = 0; i < rawLine.length; i += safeMax) {
        result.push(rawLine.slice(i, i + safeMax));
      }
    }
  }
  return result.length > 0 ? result : [''];
}

function appendPdfPageFooters(pages, docTitle, pageWidth = 612) {
  const PAGE_WIDTH = pageWidth;
  const MARGIN_X = 54;
  const totalPages = pages.length;
  const normalizedTitle = toSingleLinePdfText(docTitle) || 'Untitled Technical Spec';
  const footerTitle =
    normalizedTitle.length > 56 ? `${normalizedTitle.slice(0, 53)}...` : normalizedTitle;

  return pages.map((ops, index) => {
    const pageLabel = `Page ${index + 1} of ${totalPages}`;
    const rightX = PAGE_WIDTH - MARGIN_X - pageLabel.length * 4.7;
    const footerOps = [
      `q 0.88 0.91 0.94 RG 0.5 w ${MARGIN_X.toFixed(2)} 44.00 m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} 44.00 l S Q`,
      `BT /F1 8.5 Tf 0.45 0.50 0.58 rg 1 0 0 1 ${MARGIN_X.toFixed(2)} 31.00 Tm (${escapePdfString(footerTitle)}) Tj ET`,
      `BT /F1 8.5 Tf 0.45 0.50 0.58 rg 1 0 0 1 ${rightX.toFixed(2)} 31.00 Tm (${escapePdfString(pageLabel)}) Tj ET`,
    ];
    return [...ops, ...footerOps].join('\n');
  });
}

function buildPdfLayoutOps(document = {}, options = {}) {
  const normalizedOptions = normalizeExportOptions(options);
  const geometry = SUPPORTED_PDF_PAGE_SIZES[normalizedOptions.pageSize];
  const PAGE_WIDTH = geometry.width;
  const PAGE_HEIGHT = geometry.height;
  const MARGIN_X = 54;
  const MARGIN_TOP = 56;
  const MARGIN_BOTTOM = 62;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;
  const USABLE_HEIGHT = PAGE_HEIGHT - MARGIN_TOP - MARGIN_BOTTOM;

  const pages = [[]];
  const headings = [];
  let y = PAGE_HEIGHT - MARGIN_TOP;

  function ensureSpace(requiredHeight) {
    if (y - requiredHeight < MARGIN_BOTTOM) {
      pages.push([]);
      y = PAGE_HEIGHT - MARGIN_TOP;
    }
  }

  function pushOp(op) {
    pages[pages.length - 1].push(op);
  }

  function drawTextLine(text, { x, font = 'F1', size = 11, color = '0.06 0.09 0.16', leading = 16 }) {
    ensureSpace(leading);
    pushOp(
      `BT /${font} ${size} Tf ${color} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfString(text)}) Tj ET`
    );
    y -= leading;
  }

  function drawRule(x1, x2, strokeColor = '0.88 0.91 0.94') {
    ensureSpace(10);
    pushOp(`q ${strokeColor} RG 0.75 w ${x1.toFixed(2)} ${y.toFixed(2)} m ${x2.toFixed(2)} ${y.toFixed(2)} l S Q`);
    y -= 12;
  }

  const cleanTitle = normalizeSingleLineText(document.title) || 'Untitled Technical Spec';
  const cleanOwner = toSingleLinePdfText(
    normalizeSingleLineText(document.owner) || 'Anonymous'
  );
  const version = Number.isInteger(document.version) && document.version > 0 ? document.version : 1;
  const visibility = document.visibility === 'private' ? 'private' : 'workspace';
  const titleWrapChars = Math.max(36, Math.floor(CONTENT_WIDTH / 10.9));

  for (const line of wrapTextLines(cleanTitle, titleWrapChars)) {
    drawTextLine(line, { x: MARGIN_X, font: 'F2', size: 20, leading: 25 });
  }
  const metaSegments = [];
  if (normalizedOptions.includeMetadata) {
    metaSegments.push(`Owner: ${cleanOwner}`, `Version ${version}`, `Visibility: ${visibility}`);
  }
  if (normalizedOptions.includeStats) {
    metaSegments.push(...formatStatsSummary(computeDocumentStats(document.rootBlocks || [])));
  }
  if (metaSegments.length > 0) {
    drawTextLine(metaSegments.join(' | '), {
      x: MARGIN_X,
      font: 'F1',
      size: 9.5,
      color: '0.35 0.42 0.51',
      leading: 16,
    });
  }
  drawRule(MARGIN_X, PAGE_WIDTH - MARGIN_X);

  function renderBlocks(blocks = [], depth = 0) {
    const indent = Math.min(depth * 18, 126);
    const leftX = MARGIN_X + indent;
    const availWidth = Math.max(160, CONTENT_WIDTH - indent);

    for (const node of blocks) {
      if (!node || typeof node !== 'object') continue;

      if (node.type === 'heading') {
        const level = [1, 2, 3].includes(node.attributes?.level) ? node.attributes.level : 1;
        const size = level === 1 ? 16 : level === 2 ? 13.5 : 11.5;
        const leading = size + 6;
        const maxChars = Math.floor(availWidth / (size * 0.54));
        const cleanHeading = sanitizePlainText(node.content).trim();
        const lines = wrapTextLines(cleanHeading, maxChars);
        // Keep the full heading and at least one following line off the bottom edge of a page.
        ensureSpace(Math.min(lines.length * leading + 22, USABLE_HEIGHT - 16));
        y -= 4;
        if (cleanHeading && normalizedOptions.includeToc) {
          headings.push({
            level,
            title: toSingleLinePdfText(cleanHeading),
            pageIndex: pages.length - 1,
            leftX: Math.round(leftX),
            yTop: Math.min(PAGE_HEIGHT - 24, Math.round(y + size + 4)),
          });
        }
        for (const line of lines) {
          drawTextLine(line, { x: leftX, font: 'F2', size, leading });
        }
        y -= 2;
        if (node.children?.length) {
          renderBlocks(node.children, depth + 1);
        }
        continue;
      }

      if (node.type === 'code') {
        const lang = sanitizeCodeLanguage(node.attributes?.language, 'text');
        const codeLines = wrapCodeLines(
          sanitizeCodeText(node.content),
          Math.floor((availWidth - 16) / 5.7)
        );
        // Keep the language caption attached to at least the first line of code.
        ensureSpace(13 + 14);
        drawTextLine(`[${lang.toUpperCase()}]`, {
          x: leftX,
          font: 'F2',
          size: 8.5,
          color: '0.31 0.27 0.90',
          leading: 13,
        });
        for (const line of codeLines) {
          ensureSpace(14);
          pushOp(
            `q 0.95 0.96 0.98 rg ${leftX.toFixed(2)} ${(y - 3).toFixed(2)} ${availWidth.toFixed(2)} 14 re f Q`
          );
          drawTextLine(line, {
            x: leftX + 8,
            font: 'F3',
            size: 9.5,
            color: '0.12 0.16 0.23',
            leading: 14,
          });
        }
        y -= 6;
        continue;
      }

      if (node.type === 'callout') {
        const calloutText = sanitizePlainText(node.content).trim();
        if (calloutText || !node.children?.length) {
          const lines = wrapTextLines(
            calloutText,
            Math.floor((availWidth - 14) / 5.8)
          );
          ensureSpace(16 + (node.children?.length ? 18 : 0));
          for (const line of lines) {
            ensureSpace(16);
            pushOp(
              `q 0.31 0.27 0.90 rg ${leftX.toFixed(2)} ${(y - 3).toFixed(2)} 3 15 re f Q`
            );
            drawTextLine(line, {
              x: leftX + 10,
              font: 'F2',
              size: 10.5,
              color: '0.15 0.18 0.38',
              leading: 16,
            });
          }
        }
        if (node.children?.length) {
          renderBlocks(node.children, depth + 1);
        }
        y -= 4;
        continue;
      }

      if (node.type === 'quote') {
        const quoteText = sanitizePlainText(node.content).trim();
        if (quoteText || !node.children?.length) {
          const lines = wrapTextLines(
            quoteText,
            Math.floor((availWidth - 14) / 5.6)
          );
          ensureSpace(15 + (node.children?.length ? 18 : 0));
          for (const line of lines) {
            ensureSpace(15);
            pushOp(
              `q 0.58 0.64 0.72 rg ${leftX.toFixed(2)} ${(y - 3).toFixed(2)} 2.5 14 re f Q`
            );
            drawTextLine(line, {
              x: leftX + 10,
              font: 'F4',
              size: 10.5,
              color: '0.28 0.33 0.41',
              leading: 15,
            });
          }
        }
        if (node.children?.length) {
          renderBlocks(node.children, depth + 1);
        }
        y -= 4;
        continue;
      }

      if (node.type === 'list') {
        if (node.children?.length) {
          renderBlocks(node.children, depth);
        }
        y -= 4;
        continue;
      }

      if (node.type === 'list-item') {
        const lines = wrapTextLines(
          sanitizePlainText(node.content).trim(),
          Math.floor((availWidth - 14) / 5.6)
        );
        ensureSpace(Math.min(lines.length, 2) * 15);
        const bullet = depth > 0 ? '- ' : '* ';
        lines.forEach((line, idx) => {
          const prefix = idx === 0 ? bullet : '  ';
          drawTextLine(`${prefix}${line}`, {
            x: leftX + 4,
            font: 'F1',
            size: 10.5,
            leading: 15,
          });
        });
        if (node.children?.length) {
          renderBlocks(node.children, depth + 1);
        }
        continue;
      }

      const lines = wrapTextLines(
        sanitizePlainText(node.content).trim(),
        Math.floor(availWidth / 5.6)
      );
      for (const line of lines) {
        drawTextLine(line, { x: leftX, font: 'F1', size: 10.5, leading: 15 });
      }
      y -= 4;
      if (node.children?.length) {
        renderBlocks(node.children, depth + 1);
      }
    }
  }

  const blocks = document.rootBlocks || [];
  if (blocks.length === 0) {
    drawTextLine('(Empty document)', {
      x: MARGIN_X,
      font: 'F4',
      size: 10.5,
      color: '0.45 0.50 0.58',
      leading: 15,
    });
  } else {
    renderBlocks(blocks);
  }

  return {
    pageStreams: appendPdfPageFooters(pages, cleanTitle, PAGE_WIDTH),
    headings,
    geometry,
  };
}

function buildPdfOutlineObjects(headings, outlinesRootId, firstPageId, objects) {
  if (!Array.isArray(headings) || headings.length === 0) return;

  const rootNode = {
    id: outlinesRootId,
    level: 0,
    children: [],
  };
  const stack = [rootNode];

  headings.forEach((heading, idx) => {
    const item = {
      id: outlinesRootId + 1 + idx,
      level: heading.level,
      title: heading.title,
      pageId: firstPageId + heading.pageIndex * 2,
      leftX: heading.leftX,
      yTop: heading.yTop,
      parentId: outlinesRootId,
      prevId: null,
      nextId: null,
      children: [],
      descendantCount: 0,
    };

    while (stack.length > 1 && stack[stack.length - 1].level >= item.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    item.parentId = parent.id;
    parent.children.push(item);
    stack.push(item);
  });

  function linkAndCount(node) {
    let total = 0;
    node.children.forEach((child, idx) => {
      child.prevId = idx > 0 ? node.children[idx - 1].id : null;
      child.nextId = idx < node.children.length - 1 ? node.children[idx + 1].id : null;
      total += 1 + linkAndCount(child);
    });
    node.descendantCount = total;
    return total;
  }

  const totalOutlines = linkAndCount(rootNode);
  objects.set(
    outlinesRootId,
    `<< /Type /Outlines /First ${rootNode.children[0].id} 0 R /Last ${rootNode.children[rootNode.children.length - 1].id} 0 R /Count ${totalOutlines} >>`
  );

  function serializeItems(node) {
    for (const child of node.children) {
      const parts = [
        `/Title (${escapePdfString(child.title)})`,
        `/Parent ${child.parentId} 0 R`,
        `/Dest [${child.pageId} 0 R /XYZ ${child.leftX} ${child.yTop} null]`,
      ];
      if (child.prevId !== null) parts.push(`/Prev ${child.prevId} 0 R`);
      if (child.nextId !== null) parts.push(`/Next ${child.nextId} 0 R`);
      if (child.children.length > 0) {
        parts.push(`/First ${child.children[0].id} 0 R`);
        parts.push(`/Last ${child.children[child.children.length - 1].id} 0 R`);
        parts.push(`/Count ${child.descendantCount}`);
      }
      objects.set(child.id, `<< ${parts.join(' ')} >>`);
      serializeItems(child);
    }
  }

  serializeItems(rootNode);
}

export function astToPdfBuffer(document = {}, options = {}) {
  const normalizedOptions = normalizeExportOptions(options);
  const { pageStreams, headings, geometry } = buildPdfLayoutOps(document, normalizedOptions);

  // PDF object IDs:
  // 1: Catalog, 2: Pages, 3..6: Standard Type1 Fonts,
  // 7..6+2*N: Page/Content pairs, infoId: Document Info dictionary,
  // optional outlinesRootId..maxId: PDF /Outlines bookmark tree
  const objects = new Map();
  const pageCount = pageStreams.length;
  const firstPageId = 7;

  const pageKids = [];
  for (let i = 0; i < pageCount; i += 1) {
    const pageId = firstPageId + i * 2;
    const contentId = pageId + 1;
    pageKids.push(`${pageId} 0 R`);

    const streamBody = pageStreams[i];
    const streamBytes = Buffer.byteLength(streamBody, 'latin1');

    objects.set(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${geometry.width} ${geometry.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    objects.set(
      contentId,
      `<< /Length ${streamBytes} >>\nstream\n${streamBody}\nendstream`
    );
  }

  const infoId = firstPageId + pageCount * 2;
  const hasOutlines = normalizedOptions.includeToc && headings.length > 0;
  const outlinesRootId = infoId + 1;
  const safeTitle = toSingleLinePdfText(
    normalizeSingleLineText(document.title) || 'Untitled Technical Spec'
  );
  const safeAuthor = toSingleLinePdfText(
    normalizeSingleLineText(document.owner) || 'Anonymous'
  );

  objects.set(
    1,
    hasOutlines
      ? `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlinesRootId} 0 R /PageMode /UseOutlines >>`
      : '<< /Type /Catalog /Pages 2 0 R >>'
  );
  objects.set(2, `<< /Type /Pages /Kids [${pageKids.join(' ')}] /Count ${pageCount} >>`);
  objects.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  objects.set(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  objects.set(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
  objects.set(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >>');
  objects.set(
    infoId,
    `<< /Title (${escapePdfString(safeTitle)}) /Author (${escapePdfString(safeAuthor)}) /Subject (SyncDoc AST Technical Specification) /Creator (SyncDoc AST Engine) /Producer (SyncDoc PDF 1.4 Pipeline) >>`
  );

  if (hasOutlines) {
    buildPdfOutlineObjects(headings, outlinesRootId, firstPageId, objects);
  }

  const maxId = hasOutlines ? outlinesRootId + headings.length : infoId;
  const chunks = ['%PDF-1.4\n'];
  let offset = Buffer.byteLength(chunks[0], 'latin1');
  const offsets = [0];

  for (let id = 1; id <= maxId; id += 1) {
    offsets.push(offset);
    const entry = `${id} 0 obj\n${objects.get(id)}\nendobj\n`;
    chunks.push(entry);
    offset += Buffer.byteLength(entry, 'latin1');
  }

  const xrefOffset = offset;
  const xrefRows = ['0000000000 65535 f \n'];
  for (let id = 1; id <= maxId; id += 1) {
    xrefRows.push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }

  chunks.push(`xref\n0 ${maxId + 1}\n${xrefRows.join('')}`);
  chunks.push(
    `trailer\n<< /Size ${maxId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return Buffer.from(chunks.join(''), 'latin1');
}

export function exportDocumentAst(document, format = 'html', options = {}) {
  const normalizedFormat = String(format || 'html').trim().toLowerCase();
  if (!SUPPORTED_EXPORT_FORMATS.has(normalizedFormat)) {
    throw new AstValidationError(
      `Unsupported export format "${format}". Expected one of: html, pdf, markdown`
    );
  }
  const normalizedOptions = normalizeExportOptions(options);

  const safeDoc = {
    title: document?.title || 'Untitled Technical Spec',
    owner: document?.owner || 'Anonymous',
    version: document?.version || 1,
    visibility: document?.visibility === 'private' ? 'private' : 'workspace',
    rootBlocks: Array.isArray(document?.rootBlocks) ? document.rootBlocks : [],
  };
  const stats = computeDocumentStats(safeDoc.rootBlocks);

  if (normalizedFormat === 'pdf') {
    return {
      format: 'pdf',
      contentType: 'application/pdf',
      filename: sanitizeExportFilename(safeDoc.title, 'pdf'),
      buffer: astToPdfBuffer(safeDoc, normalizedOptions),
      stats,
    };
  }

  if (normalizedFormat === 'markdown') {
    const cleanTitle = normalizeSingleLineText(safeDoc.title) || 'Untitled Technical Spec';
    const mdBody = astToMarkdown(safeDoc.rootBlocks);
    const fullMarkdown = mdBody ? `# ${cleanTitle}\n\n${mdBody}\n` : `# ${cleanTitle}\n`;
    return {
      format: 'markdown',
      contentType: 'text/markdown; charset=utf-8',
      filename: sanitizeExportFilename(safeDoc.title, 'md'),
      buffer: Buffer.from(fullMarkdown, 'utf-8'),
      stats,
    };
  }

  return {
    format: 'html',
    contentType: 'text/html; charset=utf-8',
    filename: sanitizeExportFilename(safeDoc.title, 'html'),
    buffer: Buffer.from(astToHtmlDocument(safeDoc, normalizedOptions), 'utf-8'),
    stats,
  };
}
