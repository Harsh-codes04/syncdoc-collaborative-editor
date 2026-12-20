import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as Y from 'yjs';
import { v4 as uuidv4 } from 'uuid';
import { BlockLockManager } from '../src/realtime/blockLockManager.js';
import { attachSyncGateway } from '../src/realtime/syncGateway.js';
import { extractAstFromYDoc, populateYDocFromAst } from '../src/realtime/yjsAstBridge.js';
import { hasDangerousKey, sanitizeRequestInputs, stripDangerousKeys } from '../src/middleware/security.js';
import { applyPrivateResponseHeaders, unlockDocument } from '../src/controllers/documentController.js';
import {
  hashAccessKey,
  redactSensitiveFields,
  sanitizeAstBlocks,
  sanitizeAttributes,
  sanitizeCodeText,
  sanitizePlainText,
  sanitizeSelectionBounds,
  verifyAccessKey,
} from '../src/utils/sanitizer.js';

test('DOMPurify sanitizer strips XSS and unsafe URI schemes while preserving clean code', () => {
  assert.equal(
    sanitizePlainText('<img src=x onerror=alert(1)>Hello <script>evil()</script>World'),
    'Hello World'
  );
  assert.equal(
    sanitizePlainText('javascript:alert(1) safe text'),
    'alert(1) safe text'
  );
  assert.equal(
    sanitizeCodeText('const arr: Array<string> = []; <script>alert(1)</script>'),
    'const arr: Array<string> = []; alert(1)'
  );

  const blocks = [
    {
      blockId: uuidv4(),
      type: 'callout',
      content: '<b>Warning</b><script>steal()</script>',
      attributes: { $gt: '', note: '<svg onload=alert(1)></svg>verified' },
      parentId: null,
      order: 0,
      children: [],
    },
  ];
  sanitizeAstBlocks(blocks);
  assert.equal(blocks[0].content, 'Warning');
  assert.equal(blocks[0].attributes.$gt, undefined);
  assert.equal(blocks[0].attributes.note, 'verified');
});

test('scrypt key hashing verifies valid keys with timingSafeEqual and rejects invalid keys', () => {
  const { salt, hash } = hashAccessKey('super-secret-passphrase');
  assert.equal(salt.length, 32);
  assert.equal(hash.length, 64);
  assert.equal(verifyAccessKey('super-secret-passphrase', salt, hash), true);
  assert.equal(verifyAccessKey('wrong-passphrase', salt, hash), false);
  assert.equal(verifyAccessKey('', salt, hash), false);
});

test('security helpers detect and strip NoSQL operators and prototype pollution keys', () => {
  assert.equal(hasDangerousKey({ $where: '1 == 1' }), true);
  assert.equal(
    hasDangerousKey(JSON.parse('{"nested":{"__proto__":{"admin":true}}}')),
    true
  );
  assert.equal(hasDangerousKey({ nested: { constructor: {} } }), true);
  assert.equal(hasDangerousKey({ title: 'Clean spec' }), false);

  const parsedPayload = JSON.parse(
    '{"title":"Spec","$gt":1,"a.b":"dotted","__proto__":{"polluted":true},"constructor":"bad","nested":{"ok":true,"$ne":null}}'
  );
  const cleaned = stripDangerousKeys(parsedPayload);
  assert.deepEqual(cleaned, { title: 'Spec', nested: { ok: true } });
  assert.equal({}.polluted, undefined);
});

test('BlockLockManager enforces localized operational locking and cleans up on disconnect', () => {
  const manager = new BlockLockManager(5000);
  const docId = 'doc-1';
  const blockA = uuidv4();
  const blockB = uuidv4();

  const lockA = manager.acquireLock(docId, blockA, 'sock-1', {
    userId: 'u1',
    name: 'Alice',
    color: '#4f46e5',
  });
  assert.equal(lockA.ok, true);

  const conflict = manager.acquireLock(docId, blockA, 'sock-2', {
    userId: 'u2',
    name: 'Bob',
    color: '#059669',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.holder.name, 'Alice');

  const lockB = manager.acquireLock(docId, blockB, 'sock-2', {
    userId: 'u2',
    name: 'Bob',
    color: '#059669',
  });
  assert.equal(lockB.ok, true);

  const released = manager.releaseAllForSocket('sock-1');
  assert.equal(released.length, 1);
  assert.deepEqual(released[0].releasedBlockIds, [blockA]);
  assert.equal(manager.getRoomLocks(docId)[blockA], undefined);
  assert.equal(manager.getRoomLocks(docId)[blockB].name, 'Bob');
});

test('yjsAstBridge converts nested AST to Y.Doc and merges concurrent peer updates', () => {
  const calloutId = uuidv4();
  const childId = uuidv4();
  const yDocA = new Y.Doc();
  const yDocB = new Y.Doc();

  populateYDocFromAst(
    yDocA,
    'SyncDoc Matrix',
    [
      {
        blockId: calloutId,
        type: 'callout',
        content: 'Architecture Note',
        attributes: {},
        parentId: null,
        order: 0,
        children: [
          {
            blockId: childId,
            type: 'paragraph',
            content: 'Nested item',
            attributes: {},
            parentId: calloutId,
            order: 0,
            children: [],
          },
        ],
      },
    ],
    'init'
  );

  Y.applyUpdate(yDocB, Y.encodeStateAsUpdate(yDocA), 'remote');

  const extracted = extractAstFromYDoc(yDocB);
  assert.equal(extracted.title, 'SyncDoc Matrix');
  assert.equal(extracted.rootBlocks.length, 1);
  assert.equal(extracted.rootBlocks[0].children[0].blockId, childId);
  assert.equal(extracted.rootBlocks[0].children[0].parentId, calloutId);

  yDocA.destroy();
  yDocB.destroy();
});

test('sanitizeSelectionBounds strips XSS from blockId and clamps cursor bounds safely', () => {
  assert.equal(sanitizeSelectionBounds(null), null);
  assert.equal(sanitizeSelectionBounds([]), null);
  assert.equal(sanitizeSelectionBounds({ blockId: '<script>x()</script>' }), null);

  const sanitized = sanitizeSelectionBounds({
    blockId: '<b>block-123</b>',
    start: 25,
    end: -4,
    direction: 'backward',
    line: 0,
    column: 9999999,
  });

  assert.deepEqual(sanitized, {
    blockId: 'block-123',
    start: 0,
    end: 25,
    direction: 'backward',
    line: 1,
    column: 100000,
  });

  const invalidDir = sanitizeSelectionBounds({
    blockId: 'block-abc',
    start: 10,
    end: 20,
    direction: 'sideways',
  });
  assert.equal(invalidDir.direction, 'none');
});

test('strict DOMPurify checks block entity-encoded XSS, data URIs, control chars, and sensitive attribute smuggling', () => {
  assert.equal(
    sanitizePlainText('&lt;script&gt;alert(1)&lt;/script&gt;Clean &amp; safe'),
    'Clean & safe'
  );
  assert.equal(
    sanitizePlainText('&lt;img src=x onerror=alert(1)&gt;R&D: 1 < 2'),
    'R&D: 1 < 2'
  );
  assert.equal(
    sanitizePlainText('data:text/html,<script>alert(1)</script>payload\u0000\u0007'),
    'payload'
  );
  assert.equal(
    sanitizeCodeText('<svg onload=alert(1)></svg>const ok = Array<string>; srcdoc="<script>x</script>"'),
    'const ok = Array<string>; '
  );

  const attrs = sanitizeAttributes({
    language: 'typescript\u0000',
    accessKeyHash: 'leak',
    accessSalt: 'leak',
    accessKey: 'leak',
    __v: 9,
    note: 'data:image/svg+xml,<svg onload=alert(1)></svg>safe',
  });
  assert.deepEqual(attrs, {
    language: 'typescript',
    note: 'safe',
  });

  const redacted = redactSensitiveFields({
    _id: 'doc-1',
    title: 'Secret',
    accessKeyHash: 'hash',
    accessSalt: 'salt',
    accessKey: 'raw-key',
    __v: 2,
    nested: { accessKeyHash: 'nested-hash', ok: true },
  });
  assert.deepEqual(redacted, {
    _id: 'doc-1',
    title: 'Secret',
    nested: { ok: true },
  });
});

test('sanitizeRequestInputs rejects malformed access-key headers and applyPrivateResponseHeaders enforces no-store', async () => {
  const headers = {};
  const mockRes = {
    statusCode: 200,
    body: null,
    setHeader(name, value) {
      headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };

  applyPrivateResponseHeaders(mockRes);
  assert.equal(headers['Cache-Control'], 'no-store, no-cache, must-revalidate, private');
  assert.equal(headers.Pragma, 'no-cache');
  assert.equal(headers.Vary, 'x-doc-access-key');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['X-Robots-Tag'], 'noindex, nofollow');

  let nextCalled = false;
  sanitizeRequestInputs(
    {
      headers: { 'x-doc-access-key': ['k1', 'k2'] },
      query: {},
      params: {},
      body: {},
    },
    mockRes,
    () => {
      nextCalled = true;
    }
  );
  assert.equal(nextCalled, false);
  assert.equal(mockRes.statusCode, 400);
  assert.equal(mockRes.body?.error, 'Invalid access key header');

  await unlockDocument(
    {
      params: { id: '507f1f77bcf86cd799439011' },
      body: { accessKey: 'a'.repeat(300) },
    },
    mockRes
  );
  assert.equal(mockRes.statusCode, 400);
  assert.equal(mockRes.body?.error, 'Invalid access key length');
});

test('BlockLockManager prevents non-owner release and prunes expired TTL locks', async () => {
  const manager = new BlockLockManager(25);
  const docId = 'doc-ttl';
  const blockId = uuidv4();

  const first = manager.acquireLock(docId, blockId, 'sock-owner', {
    userId: 'u-owner',
    name: 'Owner',
    color: '#4f46e5',
  });
  assert.equal(first.ok, true);

  // Another socket cannot release the owner's lock
  assert.equal(manager.releaseLock(docId, blockId, 'sock-other'), false);
  assert.equal(manager.getRoomLocks(docId)[blockId]?.userId, 'u-owner');

  // Wait past TTL so the lock expires and becomes acquirable by another socket
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(manager.getRoomLocks(docId), {});

  const second = manager.acquireLock(docId, blockId, 'sock-other', {
    userId: 'u-other',
    name: 'Other',
    color: '#059669',
  });
  assert.equal(second.ok, true);
  assert.equal(manager.releaseLock(docId, blockId, 'sock-other'), true);
  assert.deepEqual(manager.getRoomLocks(docId), {});
});

test('sanitizer blocks unclosed/double-encoded XSS, zero-width URI smuggling, and circular redaction', () => {
  assert.equal(sanitizePlainText('&lt;img src=x onerror=alert(1)'), '');
  assert.equal(
    sanitizePlainText('&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;Safe'),
    'Safe'
  );
  assert.equal(
    sanitizePlainText('java\u200Bscript:alert(1) data:text/javascript,evil() clean'),
    'alert(1) evil() clean'
  );
  assert.equal(sanitizePlainText('R&D: 1 < 2 && 3 > 1'), 'R&D: 1 < 2 && 3 > 1');

  const circular = {
    title: 'Private Spec',
    accessKeyHash: 'secret-hash',
    accessSalt: 'secret-salt',
  };
  circular.self = circular;
  const redacted = redactSensitiveFields(circular);
  assert.equal(redacted.title, 'Private Spec');
  assert.equal(redacted.accessKeyHash, undefined);
  assert.equal(redacted.accessSalt, undefined);
  assert.equal(redacted.self, undefined);
});

test('attachSyncGateway persistRoom selects accessKeyHash and accessSalt when saving private docs', async () => {
  let selectedFields = '';
  let savedDoc = null;
  const fakeDocId = '507f1f77bcf86cd799439011';
  const blockId = uuidv4();

  const mockDocumentModel = {
    findById(id) {
      assert.equal(id, fakeDocId);
      return {
        select(fields) {
          selectedFields = fields;
          return Promise.resolve({
            _id: fakeDocId,
            title: 'Private Spec',
            visibility: 'private',
            accessKeyHash: 'hash-123',
            accessSalt: 'salt-123',
            version: 1,
            updatedAt: new Date('2026-12-20T00:00:00Z'),
            rootBlocks: [],
            markModified() {},
            async save() {
              if (!this.accessKeyHash || !this.accessSalt) {
                throw new Error('Private documents require an access key');
              }
              savedDoc = {
                title: this.title,
                version: this.version,
                rootBlocks: this.rootBlocks,
              };
            },
          });
        },
      };
    },
  };

  const httpServer = http.createServer();
  const gateway = attachSyncGateway(httpServer, {
    DocumentModel: mockDocumentModel,
  });

  try {
    const ydoc = new Y.Doc();
    populateYDocFromAst(
      ydoc,
      'Updated Private Spec',
      [
        {
          blockId,
          type: 'paragraph',
          content: 'Persisted CRDT content',
          attributes: {},
          parentId: null,
          order: 0,
          children: [],
        },
      ],
      'local'
    );
    gateway.rooms.set(fakeDocId, {
      docId: fakeDocId,
      ydoc,
      ready: Promise.resolve(),
      sockets: new Set(),
      presence: new Map(),
      persistTimer: null,
      dirty: true,
    });

    const persisted = await gateway.persistRoom(fakeDocId);
    assert.ok(persisted);
    assert.equal(selectedFields, '+accessKeyHash +accessSalt');
    assert.equal(savedDoc.title, 'Updated Private Spec');
    assert.equal(savedDoc.version, 2);
    assert.equal(savedDoc.rootBlocks[0].content, 'Persisted CRDT content');
    ydoc.destroy();
  } finally {
    gateway.io.close();
    httpServer.close();
  }
});
