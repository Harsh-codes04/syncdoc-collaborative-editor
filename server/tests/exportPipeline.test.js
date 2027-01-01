import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { AstValidationError } from '../src/utils/astValidator.js';
import {
  SUPPORTED_PDF_PAGE_SIZES,
  astNodesToHtml,
  astToHtmlDocument,
  astToPdfBuffer,
  computeDocumentStats,
  exportDocumentAst,
  normalizeExportOptions,
  sanitizeExportFilename,
} from '../src/utils/documentExporter.js';
import {
  exportDocument,
  parseExportOptionsFromQuery,
} from '../src/controllers/documentController.js';

function createSampleDocument() {
  const calloutId = uuidv4();
  const listId = uuidv4();
  return {
    title: 'SyncDoc Architecture & Security Spec',
    owner: 'Harsh',
    version: 3,
    visibility: 'private',
    accessKeyHash: 'sensitive-hash-must-not-leak',
    accessSalt: 'sensitive-salt-must-not-leak',
    rootBlocks: [
      {
        blockId: uuidv4(),
        type: 'heading',
        content: 'System Overview',
        attributes: { level: 1 },
        parentId: null,
        order: 0,
        children: [],
      },
      {
        blockId: uuidv4(),
        type: 'paragraph',
        content: 'Collaborate in real time with Yjs CRDT synchronization.',
        attributes: {},
        parentId: null,
        order: 1,
        children: [],
      },
      {
        blockId: calloutId,
        type: 'callout',
        content: 'Operational Invariant',
        attributes: {},
        parentId: null,
        order: 2,
        children: [
          {
            blockId: uuidv4(),
            type: 'paragraph',
            content: 'Private keys are never serialized in exports.',
            attributes: {},
            parentId: calloutId,
            order: 0,
            children: [],
          },
        ],
      },
      {
        blockId: uuidv4(),
        type: 'quote',
        content: 'Predictable AST invariants keep CRDT merges safe.',
        attributes: {},
        parentId: null,
        order: 3,
        children: [],
      },
      {
        blockId: listId,
        type: 'list',
        content: '',
        attributes: {},
        parentId: null,
        order: 4,
        children: [
          {
            blockId: uuidv4(),
            type: 'list-item',
            content: 'Validate parentId & order',
            attributes: {},
            parentId: listId,
            order: 0,
            children: [],
          },
          {
            blockId: uuidv4(),
            type: 'list-item',
            content: 'Sanitize DOMPurify payloads',
            attributes: {},
            parentId: listId,
            order: 1,
            children: [],
          },
        ],
      },
      {
        blockId: uuidv4(),
        type: 'code',
        content: 'const route = (x) => x < 10 ? "ok" : "high";',
        attributes: { language: 'javascript' },
        parentId: null,
        order: 5,
        children: [],
      },
    ],
  };
}

test('astToHtmlDocument renders recursive AST nodes, escapes code, strips XSS, and omits secrets', () => {
  const doc = createSampleDocument();
  doc.title = 'Spec <script>alert(1)</script> (v3)';
  doc.rootBlocks.push({
    blockId: uuidv4(),
    type: 'paragraph',
    content: '<img src=x onerror=alert(1)>Safe paragraph & notes',
    attributes: {},
    parentId: null,
    order: 6,
    children: [],
  });
  doc.rootBlocks.push({
    blockId: uuidv4(),
    type: 'code',
    content: 'const html = "<div>hello</div>";',
    attributes: { language: 'html"><script>' },
    parentId: null,
    order: 7,
    children: [],
  });

  const html = astToHtmlDocument(doc);

  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.match(html, /<footer class="doc-footer">SyncDoc AST Export &middot; 11 blocks &middot; Version 3<\/footer>/);
  assert.match(html, /<h1>System Overview<\/h1>/);
  assert.match(html, /<aside class="callout" role="note">/);
  assert.match(html, /<blockquote><p>Predictable AST invariants keep CRDT merges safe\.<\/p><\/blockquote>/);
  assert.match(html, /<ul><li><span>Validate parentId &amp; order<\/span><\/li>/);
  assert.match(html, /<code class="language-javascript">const route = \(x\) =&gt; x &lt; 10 \? &quot;ok&quot; : &quot;high&quot;;<\/code>/);
  assert.match(html, /<code class="language-text">const html = &quot;&lt;div&gt;hello&lt;\/div&gt;&quot;;<\/code>/);
  assert.match(html, /Safe paragraph &amp; notes/);

  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('onerror='), false);
  assert.equal(html.includes('sensitive-hash-must-not-leak'), false);
  assert.equal(html.includes('sensitive-salt-must-not-leak'), false);
});

test('astNodesToHtml handles heading levels and empty input safely', () => {
  assert.equal(astNodesToHtml([]), '');
  const html = astNodesToHtml([
    {
      blockId: uuidv4(),
      type: 'heading',
      content: 'Section Two',
      attributes: { level: 2 },
      children: [],
    },
    {
      blockId: uuidv4(),
      type: 'heading',
      content: 'Subsection Three',
      attributes: { level: 3 },
      children: [],
    },
  ]);

  assert.match(html, /<h2>Section Two<\/h2>/);
  assert.match(html, /<h3>Subsection Three<\/h3>/);
});

test('astToPdfBuffer generates valid multi-page PDF 1.4 with accurate xref offsets and escaped text', () => {
  const doc = createSampleDocument();
  doc.rootBlocks.push({
    blockId: uuidv4(),
    type: 'paragraph',
    content: 'Parentheses (a + b) and backslash \\ must be escaped — smart quote “test”.',
    attributes: {},
    parentId: null,
    order: 6,
    children: [],
  });

  // Add enough blocks to guarantee pagination across multiple PDF pages.
  for (let i = 0; i < 65; i += 1) {
    doc.rootBlocks.push({
      blockId: uuidv4(),
      type: 'paragraph',
      content: `Pagination verification block ${i + 1}: ensuring multi-page AST layout wraps and breaks cleanly.`,
      attributes: {},
      parentId: null,
      order: 7 + i,
      children: [],
    });
  }

  const pdfBuffer = astToPdfBuffer(doc);
  assert.equal(Buffer.isBuffer(pdfBuffer), true);

  const pdfText = pdfBuffer.toString('latin1');
  assert.equal(pdfText.startsWith('%PDF-1.4\n'), true);
  assert.match(pdfText, /\/Type \/Catalog/);
  assert.match(pdfText, /\/Type \/Pages \/Kids \[.*\] \/Count [2-9]\d*/);
  assert.match(pdfText, /Parentheses \\\(a \+ b\\\) and backslash \\\\ must be escaped - smart quote "test"\./);
  assert.equal(pdfText.includes('sensitive-hash-must-not-leak'), false);
  assert.equal(pdfText.trimEnd().endsWith('%%EOF'), true);

  // Verify xref byte offsets point directly to each `N 0 obj` header.
  const startXrefMatch = /startxref\n(\d+)\n%%EOF/.exec(pdfText);
  assert.ok(startXrefMatch);
  const xrefStart = Number(startXrefMatch[1]);
  assert.equal(pdfText.slice(xrefStart, xrefStart + 4), 'xref');

  const xrefSection = pdfText.slice(xrefStart).split('\n');
  const firstEntryLine = xrefSection[3]; // 0000000009 00000 n
  const obj1Offset = Number(firstEntryLine.slice(0, 10));
  assert.equal(pdfText.slice(obj1Offset, obj1Offset + 7), '1 0 obj');
});

test('exportDocumentAst supports html, pdf, markdown and rejects invalid formats', () => {
  const doc = createSampleDocument();

  const htmlExport = exportDocumentAst(doc, 'html');
  assert.equal(htmlExport.contentType, 'text/html; charset=utf-8');
  assert.equal(htmlExport.filename, 'syncdoc-architecture-security-spec.html');
  assert.equal(Buffer.isBuffer(htmlExport.buffer), true);

  const pdfExport = exportDocumentAst(doc, 'PDF');
  assert.equal(pdfExport.contentType, 'application/pdf');
  assert.equal(pdfExport.filename, 'syncdoc-architecture-security-spec.pdf');
  assert.equal(pdfExport.buffer.subarray(0, 8).toString('latin1'), '%PDF-1.4');

  const mdExport = exportDocumentAst(doc, 'markdown');
  assert.equal(mdExport.contentType, 'text/markdown; charset=utf-8');
  assert.equal(mdExport.filename, 'syncdoc-architecture-security-spec.md');
  assert.match(mdExport.buffer.toString('utf-8'), /^# SyncDoc Architecture & Security Spec/m);
  assert.match(mdExport.buffer.toString('utf-8'), /```javascript/);

  assert.equal(
    sanitizeExportFilename('../../../../etc/passwd <script>', 'pdf'),
    'etc-passwd.pdf'
  );

  assert.throws(
    () => exportDocumentAst(doc, 'exe'),
    (err) => err instanceof AstValidationError && err.statusCode === 400
  );
});

test('exportDocument controller rejects invalid document ID with 400', async () => {
  let statusCode = null;
  let jsonBody = null;
  const req = {
    params: { id: 'not-a-valid-object-id' },
    query: { format: 'pdf' },
    get: () => '',
  };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      jsonBody = payload;
      return this;
    },
  };

  await exportDocument(req, res);
  assert.equal(statusCode, 400);
  assert.equal(jsonBody?.error, 'Invalid document ID');
});

test('astToPdfBuffer writes sanitized /Info metadata, accurate /Info xref offset, and Page X of Y footers', () => {
  const doc = createSampleDocument();
  doc.title = 'Spec <script>alert(1)</script> (PDF)';
  doc.owner = 'Harsh <img src=x onerror=alert(1)>';
  for (let i = 0; i < 65; i += 1) {
    doc.rootBlocks.push({
      blockId: uuidv4(),
      type: 'paragraph',
      content: `Footer pagination check ${i + 1}: verifying Page X of Y labels and xref table.`,
      attributes: {},
      parentId: null,
      order: 6 + i,
      children: [],
    });
  }

  const pdfText = astToPdfBuffer(doc).toString('latin1');
  const countMatch = /\/Type \/Pages \/Kids \[.*\] \/Count (\d+)/.exec(pdfText);
  assert.ok(countMatch);
  const pageCount = Number(countMatch[1]);
  assert.ok(pageCount >= 2);

  assert.match(pdfText, /\(Page 1 of \d+\) Tj/);
  assert.ok(pdfText.includes(`(Page ${pageCount} of ${pageCount}) Tj`));

  const trailerInfoMatch = /\/Info (\d+) 0 R/.exec(pdfText);
  assert.ok(trailerInfoMatch);
  const infoId = Number(trailerInfoMatch[1]);

  const startXrefMatch = /startxref\n(\d+)\n%%EOF/.exec(pdfText);
  assert.ok(startXrefMatch);
  const xrefSection = pdfText.slice(Number(startXrefMatch[1])).split('\n');
  const infoEntry = xrefSection[2 + infoId];
  const infoOffset = Number(infoEntry.slice(0, 10));
  assert.equal(pdfText.slice(infoOffset, infoOffset + `${infoId} 0 obj`.length), `${infoId} 0 obj`);

  assert.match(pdfText, /\/Title \(Spec  \\\(PDF\\\)\)|\/Title \(Spec \\\(PDF\\\)\)/);
  assert.match(pdfText, /\/Author \(Harsh\)/);
  assert.match(pdfText, /\/Producer \(SyncDoc PDF 1\.4 Pipeline\)/);
  assert.equal(pdfText.includes('<script>'), false);
  assert.equal(pdfText.includes('sensitive-hash-must-not-leak'), false);
});

test('astToHtmlDocument emits noindex robots meta only for private documents', () => {
  const privateDoc = createSampleDocument();
  privateDoc.visibility = 'private';
  const privateHtml = astToHtmlDocument(privateDoc);
  assert.match(privateHtml, /<meta name="robots" content="noindex, nofollow" \/>/);

  const workspaceDoc = createSampleDocument();
  workspaceDoc.visibility = 'workspace';
  const workspaceHtml = astToHtmlDocument(workspaceDoc);
  assert.equal(workspaceHtml.includes('noindex, nofollow'), false);
});

test('HTML and PDF exporters keep code captions attached across page breaks and omit empty container leads', () => {
  const calloutId = uuidv4();
  const quoteId = uuidv4();
  const blocks = [
    {
      blockId: calloutId,
      type: 'callout',
      content: '   ',
      attributes: {},
      parentId: null,
      order: 0,
      children: [
        {
          blockId: uuidv4(),
          type: 'paragraph',
          content: 'Nested callout child only',
          attributes: {},
          parentId: calloutId,
          order: 0,
          children: [],
        },
      ],
    },
    {
      blockId: quoteId,
      type: 'quote',
      content: '',
      attributes: {},
      parentId: null,
      order: 1,
      children: [
        {
          blockId: uuidv4(),
          type: 'paragraph',
          content: 'Nested quote child only',
          attributes: {},
          parentId: quoteId,
          order: 0,
          children: [],
        },
      ],
    },
  ];

  const html = astNodesToHtml(blocks);
  assert.equal(html.includes('<p class="callout-lead"></p>'), false);
  assert.equal(html.includes('<blockquote><p></p>'), false);
  assert.match(html, /<aside class="callout" role="note"><p>Nested callout child only<\/p><\/aside>/);
  assert.match(html, /<blockquote><p>Nested quote child only<\/p><\/blockquote>/);

  // Fill page 1 right up to the threshold before a code block so its caption must move with its code line.
  const paddedBlocks = [];
  for (let i = 0; i < 33; i += 1) {
    paddedBlocks.push({
      blockId: uuidv4(),
      type: 'paragraph',
      content: `Filler line ${i + 1}`,
      attributes: {},
      parentId: null,
      order: i,
      children: [],
    });
  }
  paddedBlocks.push({
    blockId: uuidv4(),
    type: 'code',
    content: 'const keptTogether = true;',
    attributes: { language: 'typescript' },
    parentId: null,
    order: 33,
    children: [],
  });

  const pdfText = astToPdfBuffer({
    title: 'Orphan Prevention Spec',
    owner: 'Engineer',
    rootBlocks: paddedBlocks,
  }).toString('latin1');

  const streamMatches = [...pdfText.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]);
  assert.ok(streamMatches.length >= 2);
  const pageWithCaption = streamMatches.find((stream) => stream.includes('([TYPESCRIPT]) Tj'));
  assert.ok(pageWithCaption);
  assert.equal(pageWithCaption.includes('(const keptTogether = true;) Tj'), true);
});

test('astToHtmlDocument generates Table of Contents with unique anchors for multi-heading specs and omits for single-heading', () => {
  const singleHeadingDoc = createSampleDocument();
  const singleHtml = astToHtmlDocument(singleHeadingDoc);
  assert.equal(singleHtml.includes('class="doc-toc"'), false);

  const multiHeadingDoc = createSampleDocument();
  multiHeadingDoc.rootBlocks.push(
    {
      blockId: uuidv4(),
      type: 'heading',
      content: 'System Overview',
      attributes: { level: 2 },
      parentId: null,
      order: 6,
      children: [],
    },
    {
      blockId: uuidv4(),
      type: 'heading',
      content: 'CRDT <script>alert(1)</script> Sync',
      attributes: { level: 3 },
      parentId: null,
      order: 7,
      children: [],
    }
  );

  const multiHtml = astToHtmlDocument(multiHeadingDoc);
  assert.match(multiHtml, /<nav class="doc-toc" aria-label="Table of contents">/);
  assert.match(multiHtml, /<li class="toc-item toc-level-1"><a href="#sec-system-overview">System Overview<\/a><\/li>/);
  assert.match(multiHtml, /<li class="toc-item toc-level-2"><a href="#sec-system-overview-2">System Overview<\/a><\/li>/);
  assert.match(multiHtml, /<li class="toc-item toc-level-3"><a href="#sec-crdt-sync">CRDT\s+Sync<\/a><\/li>/);
  assert.match(multiHtml, /<span id="sec-system-overview" class="toc-anchor" aria-hidden="true"><\/span><h1>System Overview<\/h1>/);
  assert.match(multiHtml, /<span id="sec-system-overview-2" class="toc-anchor" aria-hidden="true"><\/span><h2>System Overview<\/h2>/);
  assert.equal(multiHtml.includes('<script>'), false);
});

test('astToPdfBuffer builds hierarchical /Outlines bookmarks with valid xref offsets and keeps wrapped headings together', () => {
  const listId = uuidv4();
  const itemId = uuidv4();
  const nestedListId = uuidv4();
  const nestedItemId = uuidv4();

  const doc = {
    title: 'Outline & Pagination Spec',
    owner: 'Engineer',
    version: 2,
    visibility: 'workspace',
    rootBlocks: [
      {
        blockId: uuidv4(),
        type: 'heading',
        content: 'Architecture',
        attributes: { level: 1 },
        parentId: null,
        order: 0,
        children: [],
      },
      {
        blockId: uuidv4(),
        type: 'heading',
        content: 'CRDT Layer',
        attributes: { level: 2 },
        parentId: null,
        order: 1,
        children: [],
      },
      {
        blockId: listId,
        type: 'list',
        content: '',
        attributes: {},
        parentId: null,
        order: 2,
        children: [
          {
            blockId: itemId,
            type: 'list-item',
            content: 'Top bullet',
            attributes: {},
            parentId: listId,
            order: 0,
            children: [
              {
                blockId: nestedListId,
                type: 'list',
                content: '',
                attributes: {},
                parentId: itemId,
                order: 0,
                children: [
                  {
                    blockId: nestedItemId,
                    type: 'list-item',
                    content: 'Nested bullet',
                    attributes: {},
                    parentId: nestedListId,
                    order: 0,
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  for (let i = 0; i < 29; i += 1) {
    doc.rootBlocks.push({
      blockId: uuidv4(),
      type: 'paragraph',
      content: `Spacing line ${i + 1}`,
      attributes: {},
      parentId: null,
      order: 3 + i,
      children: [],
    });
  }

  doc.rootBlocks.push({
    blockId: uuidv4(),
    type: 'heading',
    content: 'Wrapped Heading That Must Stay Together Across Any Page Break Boundary',
    attributes: { level: 1 },
    parentId: null,
    order: 32,
    children: [],
  });

  const pdfText = astToPdfBuffer(doc).toString('latin1');
  assert.match(pdfText, /\/Outlines \d+ 0 R \/PageMode \/UseOutlines/);
  assert.match(pdfText, /\/Type \/Outlines \/First \d+ 0 R \/Last \d+ 0 R \/Count 3/);
  assert.match(pdfText, /\/Title \(Architecture\) \/Parent \d+ 0 R \/Dest \[7 0 R \/XYZ \d+ \d+ null\]/);
  assert.match(pdfText, /\/Title \(CRDT Layer\) \/Parent \d+ 0 R \/Dest \[7 0 R \/XYZ \d+ \d+ null\]/);
  assert.match(pdfText, /\/Title \(Wrapped Heading That Must Stay Together Across Any Page Break Boundary\) \/Parent \d+ 0 R \/Dest \[9 0 R \/XYZ \d+ \d+ null\]/);
  assert.match(pdfText, /\(\* Top bullet\) Tj/);
  assert.match(pdfText, /\(- Nested bullet\) Tj/);

  // Verify every object in the xref table points accurately to its `N 0 obj` header.
  const startXrefMatch = /startxref\n(\d+)\n%%EOF/.exec(pdfText);
  assert.ok(startXrefMatch);
  const xrefLines = pdfText.slice(Number(startXrefMatch[1])).split('\n');
  const sizeMatch = /\/Size (\d+)/.exec(pdfText);
  assert.ok(sizeMatch);
  const totalObjects = Number(sizeMatch[1]) - 1;
  for (let id = 1; id <= totalObjects; id += 1) {
    const entryOffset = Number(xrefLines[2 + id].slice(0, 10));
    assert.equal(pdfText.slice(entryOffset, entryOffset + `${id} 0 obj`.length), `${id} 0 obj`);
  }

  // Wrapped heading lines must all appear on page 2 (stream 2), never split across page 1 and 2.
  const streams = [...pdfText.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]);
  assert.equal(streams[0].includes('Wrapped Heading'), false);
  assert.equal(streams[1].includes('Wrapped Heading'), true);
  assert.equal(streams[1].includes('Boundary'), true);
});

test('HTML export preserves multi-line prose with <br /> and omits empty paragraph leads with children', () => {
  const parentId = uuidv4();
  const html = astNodesToHtml([
    {
      blockId: parentId,
      type: 'paragraph',
      content: '   ',
      attributes: {},
      parentId: null,
      order: 0,
      children: [
        {
          blockId: uuidv4(),
          type: 'paragraph',
          content: 'Line 1\r\nLine 2\r<script>alert(1)</script>Line 3 & more',
          attributes: {},
          parentId,
          order: 0,
          children: [],
        },
      ],
    },
    {
      blockId: uuidv4(),
      type: 'callout',
      content: 'Rule A\nRule B',
      attributes: {},
      parentId: null,
      order: 1,
      children: [],
    },
    {
      blockId: uuidv4(),
      type: 'quote',
      content: 'Quote 1\nQuote 2',
      attributes: {},
      parentId: null,
      order: 2,
      children: [],
    },
    {
      blockId: uuidv4(),
      type: 'list',
      content: '',
      attributes: {},
      parentId: null,
      order: 3,
      children: [
        {
          blockId: uuidv4(),
          type: 'list-item',
          content: 'Item A\nItem B',
          attributes: {},
          parentId: null,
          order: 0,
          children: [],
        },
      ],
    },
  ]);

  assert.equal(html.includes('<p></p>'), false);
  assert.match(html, /<div class="nested-children"><p>Line 1<br \/>\nLine 2<br \/>\nLine 3 &amp; more<\/p><\/div>/);
  assert.match(html, /<p class="callout-lead">Rule A<br \/>\nRule B<\/p>/);
  assert.match(html, /<blockquote><p>Quote 1<br \/>\nQuote 2<\/p><\/blockquote>/);
  assert.match(html, /<li><span>Item A<br \/>\nItem B<\/span><\/li>/);
  assert.equal(html.includes('<script>'), false);
});

test('HTML, PDF, and Markdown exports normalize multi-line metadata, bookmarks, and PDF code languages', () => {
  const doc = {
    title: 'Line 1\r\nLine 2\rTitle',
    owner: 'Ada\nLovelace',
    version: 4,
    visibility: 'workspace',
    rootBlocks: [
      {
        blockId: uuidv4(),
        type: 'heading',
        content: 'Heading\r\nOne',
        attributes: { level: 1 },
        parentId: null,
        order: 0,
        children: [],
      },
      {
        blockId: uuidv4(),
        type: 'heading',
        content: 'Heading\rTwo',
        attributes: { level: 2 },
        parentId: null,
        order: 1,
        children: [],
      },
      {
        blockId: uuidv4(),
        type: 'code',
        content: 'const x = 1;',
        attributes: { language: 'js\nBT /F1 20 Tf' },
        parentId: null,
        order: 2,
        children: [],
      },
    ],
  };

  const html = astToHtmlDocument(doc);
  assert.match(html, /<title>Line 1 Line 2 Title<\/title>/);
  assert.match(html, /<h1 class="doc-title">Line 1 Line 2 Title<\/h1>/);
  assert.match(html, /Owner: Ada Lovelace/);
  assert.match(html, /<a href="#sec-heading-one">Heading One<\/a>/);
  assert.match(html, /<a href="#sec-heading-two">Heading Two<\/a>/);

  const md = exportDocumentAst(doc, 'markdown').buffer.toString('utf-8');
  assert.match(md, /^# Line 1 Line 2 Title\n/);

  const pdfText = astToPdfBuffer(doc).toString('latin1');
  assert.match(pdfText, /\/Title \(Line 1 Line 2 Title\)/);
  assert.match(pdfText, /\/Author \(Ada Lovelace\)/);
  assert.match(pdfText, /\/Title \(Heading One\)/);
  assert.match(pdfText, /\/Title \(Heading Two\)/);
  assert.match(pdfText, /\(Owner: Ada Lovelace \| Version 4 \| Visibility: workspace\) Tj/);
  assert.match(pdfText, /\(Line 1 Line 2 Title\) Tj/);
  assert.match(pdfText, /\(\[TEXT\]\) Tj/);
  assert.equal(pdfText.includes('BT /F1 20 Tf'), false);
  assert.equal(pdfText.includes('Heading\r'), false);
  assert.equal(pdfText.includes('Line 1\nLine 2'), false);
});

test('computeDocumentStats and normalizeExportOptions validate options and handle cyclic ASTs safely', () => {
  const doc = createSampleDocument();
  const stats = computeDocumentStats(doc.rootBlocks);

  assert.equal(stats.blockCount, 9);
  assert.equal(stats.byType.heading, 1);
  assert.equal(stats.byType.callout, 1);
  assert.equal(stats.byType.code, 1);
  assert.equal(stats.byType['list-item'], 2);
  assert.ok(stats.wordCount > 20);
  assert.equal(stats.readingTimeMinutes, 1);

  assert.deepEqual(computeDocumentStats([]), {
    blockCount: 0,
    wordCount: 0,
    characterCount: 0,
    readingTimeMinutes: 0,
    byType: {},
  });

  const cyclicNode = {
    blockId: uuidv4(),
    type: 'callout',
    content: 'Root note',
    attributes: {},
    parentId: null,
    order: 0,
    children: [],
  };
  cyclicNode.children.push(cyclicNode);
  assert.equal(computeDocumentStats([cyclicNode]).blockCount, 1);

  assert.deepEqual(normalizeExportOptions(), {
    pageSize: 'letter',
    includeToc: true,
    includeMetadata: true,
    includeStats: false,
  });
  assert.deepEqual(
    normalizeExportOptions({
      pageSize: 'A4',
      includeToc: false,
      includeMetadata: false,
      includeStats: true,
    }),
    {
      pageSize: 'a4',
      includeToc: false,
      includeMetadata: false,
      includeStats: true,
    }
  );
  assert.throws(
    () => normalizeExportOptions({ pageSize: 'tabloid' }),
    (err) => err instanceof AstValidationError && err.statusCode === 400
  );
});

test('HTML export renders inline Markdown safely and honors includeToc, includeMetadata, and includeStats', () => {
  const doc = createSampleDocument();
  doc.rootBlocks.push(
    {
      blockId: uuidv4(),
      type: 'heading',
      content: 'Inline Formatting',
      attributes: { level: 2 },
      parentId: null,
      order: 6,
      children: [],
    },
    {
      blockId: uuidv4(),
      type: 'paragraph',
      content: 'Use **strict** checks, *safe* defaults, and `const x = **literal**;` with `<script>alert(1)</script>`.',
      attributes: {},
      parentId: null,
      order: 7,
      children: [],
    }
  );

  const html = astToHtmlDocument(doc, {
    includeToc: false,
    includeMetadata: false,
    includeStats: true,
  });

  assert.equal(html.includes('class="doc-toc"'), false);
  assert.equal(html.includes('class="doc-subtitle"'), false);
  assert.match(html, /<p class="doc-stats">\d+ words &middot; ~\d+ min read &middot; 1 code block<\/p>|<p class="doc-stats">\d+ words · ~\d+ min read · 1 code block<\/p>/);
  assert.match(html, /<strong>strict<\/strong>/);
  assert.match(html, /<em>safe<\/em>/);
  assert.match(html, /<code>const x = \*\*literal\*\*;<\/code>/);
  assert.equal(html.includes('<strong>literal</strong>'), false);
  assert.equal(html.includes('<script>'), false);
  assert.match(html, /<code class="language-javascript">const route = \(x\) =&gt; x &lt; 10 \? &quot;ok&quot; : &quot;high&quot;;<\/code>/);
});

test('PDF export supports A4 geometry, omits outlines/metadata when disabled, and parses query flags strictly', () => {
  const doc = createSampleDocument();
  doc.rootBlocks.push({
    blockId: uuidv4(),
    type: 'heading',
    content: 'A4 Section',
    attributes: { level: 2 },
    parentId: null,
    order: 6,
    children: [],
  });

  const a4Result = exportDocumentAst(doc, 'pdf', {
    pageSize: 'a4',
    includeToc: false,
    includeMetadata: false,
    includeStats: true,
  });
  const a4Text = a4Result.buffer.toString('latin1');
  assert.equal(a4Result.stats.blockCount, 10);
  assert.match(
    a4Text,
    new RegExp(`/MediaBox \\[0 0 ${SUPPORTED_PDF_PAGE_SIZES.a4.width} ${SUPPORTED_PDF_PAGE_SIZES.a4.height}\\]`)
  );
  assert.equal(a4Text.includes('/Outlines'), false);
  assert.equal(a4Text.includes('/PageMode /UseOutlines'), false);
  assert.equal(a4Text.includes('(Owner:'), false);
  assert.match(a4Text, /\(\d+ words \| ~\d+ min read \| 1 code block\) Tj/);

  const startXrefMatch = /startxref\n(\d+)\n%%EOF/.exec(a4Text);
  assert.ok(startXrefMatch);
  const xrefLines = a4Text.slice(Number(startXrefMatch[1])).split('\n');
  const sizeMatch = /\/Size (\d+)/.exec(a4Text);
  assert.ok(sizeMatch);
  const totalObjects = Number(sizeMatch[1]) - 1;
  for (let id = 1; id <= totalObjects; id += 1) {
    const entryOffset = Number(xrefLines[2 + id].slice(0, 10));
    assert.equal(a4Text.slice(entryOffset, entryOffset + `${id} 0 obj`.length), `${id} 0 obj`);
  }

  assert.deepEqual(
    parseExportOptionsFromQuery({
      pageSize: 'a4',
      includeToc: '0',
      includeMetadata: 'false',
      includeStats: '1',
    }),
    {
      pageSize: 'a4',
      includeToc: false,
      includeMetadata: false,
      includeStats: true,
    }
  );
  assert.throws(
    () => parseExportOptionsFromQuery({ includeToc: 'maybe' }),
    (err) => err instanceof AstValidationError && err.statusCode === 400
  );
});
