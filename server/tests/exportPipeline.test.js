import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { AstValidationError } from '../src/utils/astValidator.js';
import {
  astNodesToHtml,
  astToHtmlDocument,
  astToPdfBuffer,
  exportDocumentAst,
  sanitizeExportFilename,
} from '../src/utils/documentExporter.js';
import { exportDocument } from '../src/controllers/documentController.js';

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
