import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as Y from 'yjs';
import { v4 as uuidv4 } from 'uuid';
import { io as ioClient } from '../../client/node_modules/socket.io-client/build/esm/index.js';
import app, { getAllowedOrigins } from '../src/app.js';
import { buildMongoConnectOptions } from '../src/config/db.js';
import { BlockLockManager } from '../src/realtime/blockLockManager.js';
import { attachSyncGateway } from '../src/realtime/syncGateway.js';
import {
  extractAstFromYDoc,
  populateYDocFromAst,
  sanitizeYDocAst,
} from '../src/realtime/yjsAstBridge.js';
import {
  guardAccessKeyHeaderRateLimit,
  hasDangerousKey,
  sanitizeRequestInputs,
  stripDangerousKeys,
} from '../src/middleware/security.js';
import {
  applyPrivateResponseHeaders,
  unlockDocument,
} from '../src/controllers/documentController.js';
import { validateAndNormalizeAst } from '../src/utils/astValidator.js';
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

test('sanitizer blocks double-encoded URIs, semicolon-less entities, tab-split schemes, and prototype keys', () => {
  assert.equal(
    sanitizePlainText('&amp;#x6a;avascript:alert(1)safe'),
    'alert(1)safe'
  );
  assert.equal(
    sanitizePlainText('&amp;#x3cimg src=x onerror=alert(1)'),
    ''
  );
  assert.equal(
    sanitizePlainText('java\tscript:alert(1) vb\nscript:evil() data:text/xml;base64,PHN2Zz4= ok'),
    'alert(1) evil() PHN2Zz4= ok'
  );

  const polluted = JSON.parse('{"title":"Spec","__proto__":{"pwn":true},"constructor":"bad","accessKeyHash":"h"}');
  const redacted = redactSensitiveFields(polluted);
  assert.deepEqual(redacted, { title: 'Spec' });
  assert.equal(Object.hasOwn(redacted, '__proto__'), false);
  assert.equal(Object.hasOwn(redacted, 'constructor'), false);
});

test('sanitizeYDocAst strips CRDT XSS and forbidden attributes while leaving clean docs untouched', () => {
  const blockId = uuidv4();
  const codeId = uuidv4();
  const ydoc = new Y.Doc();

  populateYDocFromAst(
    ydoc,
    '<script>alert(1)</script>CRDT Security Spec',
    [
      {
        blockId,
        type: 'paragraph',
        content: '<img src=x onerror=alert(1)>Safe body',
        attributes: {
          $where: '1 == 1',
          'nested.key': 'bad',
          accessKeyHash: 'leak',
          accessSalt: 'leak',
          note: 'java\tscript:alert(1)clean',
        },
        parentId: null,
        order: 0,
        children: [],
      },
      {
        blockId: codeId,
        type: 'code',
        content: 'const items: Array<string> = []; <script>evil()</script>',
        attributes: { language: 'typescript' },
        parentId: null,
        order: 1,
        children: [],
      },
    ],
    'init'
  );

  // Inject __proto__ key directly into Y.Map to test prototype-key scrubbing.
  ydoc.getMap('nodes').get(blockId).get('attributes').set('__proto__', 'pollute');

  const changed = sanitizeYDocAst(ydoc, 'server-sanitize');
  assert.equal(changed, true);

  const ast = extractAstFromYDoc(ydoc);
  assert.equal(ast.title, 'CRDT Security Spec');
  assert.equal(ast.rootBlocks[0].content, 'Safe body');
  assert.deepEqual(ast.rootBlocks[0].attributes, { note: 'alert(1)clean' });
  assert.equal(ast.rootBlocks[1].content, 'const items: Array<string> = []; evil()');

  // Second pass on already-clean Y.Doc must be a no-op.
  assert.equal(sanitizeYDocAst(ydoc, 'server-sanitize'), false);
  ydoc.destroy();
});

test('attachSyncGateway rejects oversized join keys and sanitizes malicious yjs:update payloads in flight', async () => {
  const docId = '507f1f77bcf86cd799439022';
  const blockId = uuidv4();
  const mockDocumentModel = {
    findById(id) {
      assert.equal(id, docId);
      return {
        select() {
          return Promise.resolve({
            _id: docId,
            title: 'Gateway Spec',
            visibility: 'workspace',
            version: 1,
            rootBlocks: [
              {
                blockId,
                type: 'paragraph',
                content: 'Initial',
                attributes: {},
                parentId: null,
                order: 0,
                children: [],
              },
            ],
            markModified() {},
            async save() {},
          });
        },
      };
    },
  };

  const httpServer = http.createServer();
  const gateway = attachSyncGateway(httpServer, {
    DocumentModel: mockDocumentModel,
    persistDebounceMs: 60_000,
  });

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  const url = `http://127.0.0.1:${port}`;

  const peerA = ioClient(url, { transports: ['websocket'] });
  const peerB = ioClient(url, { transports: ['websocket'] });

  try {
    await Promise.all([
      new Promise((resolve) => peerA.once('connect', resolve)),
      new Promise((resolve) => peerB.once('connect', resolve)),
    ]);

    const badKeyErrPromise = new Promise((resolve) => peerA.once('sync:error', resolve));
    peerA.emit('join-document', {
      docId,
      accessKey: 'k'.repeat(300),
      user: { userId: 'u-a', name: 'Alice' },
    });
    const badKeyErr = await badKeyErrPromise;
    assert.equal(badKeyErr.requiresKey, true);
    assert.equal(badKeyErr.error, 'Invalid access key length');

    const initA = new Promise((resolve) => peerA.once('yjs:init', resolve));
    const initB = new Promise((resolve) => peerB.once('yjs:init', resolve));
    peerA.emit('join-document', { docId, user: { userId: 'u-a', name: 'Alice' } });
    peerB.emit('join-document', { docId, user: { userId: 'u-b', name: 'Bob' } });
    const [aData, bData] = await Promise.all([initA, initB]);

    const yA = new Y.Doc();
    const yB = new Y.Doc();
    Y.applyUpdate(yA, new Uint8Array(aData.update), 'remote');
    Y.applyUpdate(yB, new Uint8Array(bData.update), 'remote');

    const peerASanitized = new Promise((resolve) => peerA.once('yjs:update', resolve));
    const peerBSanitized = new Promise((resolve) => peerB.once('yjs:update', resolve));

    let maliciousUpdate = null;
    yA.on('update', (u, origin) => {
      if (origin === 'local') maliciousUpdate = u;
    });
    yA.transact(() => {
      const yText = yA.getMap('nodes').get(blockId).get('content');
      yText.delete(0, yText.length);
      yText.insert(0, '<img src=x onerror=alert(1)>Clean update');
      yA.getMap('nodes').get(blockId).get('attributes').set('accessKeyHash', 'leak');
    }, 'local');

    peerA.emit('yjs:update', { update: maliciousUpdate });

    const [aPayload, bPayload] = await Promise.all([peerASanitized, peerBSanitized]);
    Y.applyUpdate(yA, new Uint8Array(aPayload.update), 'remote');
    Y.applyUpdate(yB, new Uint8Array(bPayload.update), 'remote');

    const astA = extractAstFromYDoc(yA);
    const astB = extractAstFromYDoc(yB);
    assert.equal(astA.rootBlocks[0].content, 'Clean update');
    assert.equal(astB.rootBlocks[0].content, 'Clean update');
    assert.equal(astB.rootBlocks[0].attributes.accessKeyHash, undefined);

    yA.destroy();
    yB.destroy();
  } finally {
    for (const room of gateway.rooms.values()) {
      if (room.persistTimer) {
        clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      room.ydoc.destroy();
    }
    gateway.rooms.clear();
    peerA.disconnect();
    peerB.disconnect();
    gateway.io.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('sanitizer blocks multi-layer encoded XSS, Tab/nested URI smuggling, and preserves Dates/ObjectIds on redaction', () => {
  // 4x+ entity-encoded script tag must never survive decoding passes
  assert.equal(
    sanitizePlainText(
      '&amp;amp;amp;lt;script&amp;amp;amp;gt;alert(1)&amp;amp;amp;lt;/script&amp;amp;amp;gt;Clean Spec'
    ),
    'Clean Spec'
  );
  // Named &Tab; smuggling and tag/data-URI chained javascript: reconstruction
  assert.equal(
    sanitizePlainText(
      'java&amp;Tab;script:alert(1) data:text/html,java<script></script>script:evil() safe'
    ),
    'alert(1) evil() safe'
  );
  // Style/form/template tags stripped from code blocks while preserving TS generics
  assert.equal(
    sanitizeCodeText(
      '<style>body{}</style><template><script>x()</script></template>const map: Map<string, number> = new Map();'
    ),
    'body{}x()const map: Map<string, number> = new Map();'
  );

  // Case-insensitive credential key stripping in attributes and Y.Doc
  const attrs = sanitizeAttributes({
    AccessKeyHash: 'leak',
    ACCESSKEY: 'leak',
    AccessSalt: 'leak',
    language: 'typescript',
  });
  assert.deepEqual(attrs, { language: 'typescript' });

  // Redaction strips case-variants of private keys while preserving Date and ObjectId-like values
  const createdAt = new Date('2026-12-20T12:00:00.000Z');
  const fakeObjectId = {
    toHexString: () => '507f1f77bcf86cd799439011',
  };
  const redacted = redactSensitiveFields({
    _id: fakeObjectId,
    title: 'Private Spec',
    createdAt,
    AccessKeyHash: 'hash',
    accesssalt: 'salt',
    accessKey: 'secret',
    nested: { AccessKey: 'nested-secret', ok: true },
  });
  assert.equal(redacted._id, fakeObjectId);
  assert.ok(redacted.createdAt instanceof Date);
  assert.equal(redacted.createdAt.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.equal(redacted.AccessKeyHash, undefined);
  assert.equal(redacted.accesssalt, undefined);
  assert.equal(redacted.accessKey, undefined);
  assert.deepEqual(redacted.nested, { ok: true });
});

test('attachSyncGateway rejects null socket payloads cleanly and falls back when userId is pure XSS', async () => {
  const docId = '507f1f77bcf86cd799439033';
  const mockDocumentModel = {
    findById() {
      return {
        select() {
          return Promise.resolve({
            _id: docId,
            title: 'Socket Guard Spec',
            visibility: 'workspace',
            version: 1,
            rootBlocks: [],
            markModified() {},
            async save() {},
          });
        },
      };
    },
  };

  const httpServer = http.createServer();
  const gateway = attachSyncGateway(httpServer, {
    DocumentModel: mockDocumentModel,
    persistDebounceMs: 60_000,
  });

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  const client = ioClient(`http://127.0.0.1:${port}`, { transports: ['websocket'] });

  try {
    await new Promise((resolve) => client.once('connect', resolve));

    const invalidJoinErrPromise = new Promise((resolve) => client.once('sync:error', resolve));
    client.emit('join-document', null);
    const invalidJoinErr = await invalidJoinErrPromise;
    assert.equal(invalidJoinErr.error, 'Invalid join payload');

    const initPromise = new Promise((resolve) => client.once('yjs:init', resolve));
    client.emit('join-document', {
      docId,
      user: { userId: '<script>alert(1)</script>', name: '<b>Analyst</b>' },
    });
    const initPayload = await initPromise;
    assert.equal(initPayload.users.length, 1);
    assert.ok(initPayload.users[0].userId.length > 0);
    assert.equal(initPayload.users[0].name, 'Analyst');

    // Null payloads on subsequent events must not crash the gateway
    client.emit('yjs:update', null);
    client.emit('presence:update', null);
    client.emit('block:lock', null);
    client.emit('block:unlock', null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(gateway.rooms.get(docId)?.sockets.size, 1);
  } finally {
    for (const room of gateway.rooms.values()) {
      if (room.persistTimer) {
        clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      room.ydoc.destroy();
    }
    gateway.rooms.clear();
    client.disconnect();
    gateway.io.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('sanitizer strips ecmascript/vbscript/xsl and tab-split data URIs, and guardAccessKeyHeaderRateLimit throttles key headers', async () => {
  assert.equal(
    sanitizePlainText(
      'data:text/ecmascript,evil() data:application/ecmascript,x() data:text/vbscript,msg() data:text/xsl,y() d\ta\tt\ta:text/html,<script>z()</script>ok'
    ),
    'evil() x() msg() y() ok'
  );

  // Without x-doc-access-key, guardAccessKeyHeaderRateLimit passes through without invoking authRateLimiter.
  const noKeyHeaders = {};
  let nextCount = 0;
  await new Promise((resolve) => {
    guardAccessKeyHeaderRateLimit(
      {
        headers: {},
        get: () => undefined,
      },
      {
        setHeader(k, v) {
          noKeyHeaders[k] = v;
        },
      },
      () => {
        nextCount += 1;
        resolve();
      }
    );
  });
  assert.equal(nextCount, 1);
  assert.equal(noKeyHeaders['RateLimit-Policy'], undefined);

  // With x-doc-access-key, guardAccessKeyHeaderRateLimit invokes authRateLimiter and attaches RateLimit headers.
  const keyedHeaders = {};
  await new Promise((resolve) => {
    guardAccessKeyHeaderRateLimit(
      {
        ip: '198.51.100.42',
        app: { get: () => false },
        headers: { 'x-doc-access-key': 'candidate-key' },
        get: (name) => (name.toLowerCase() === 'x-doc-access-key' ? 'candidate-key' : undefined),
      },
      {
        setHeader(k, v) {
          keyedHeaders[k] = v;
        },
        status() {
          return this;
        },
        send() {
          resolve();
        },
        json() {
          resolve();
        },
      },
      () => {
        nextCount += 1;
        resolve();
      }
    );
  });
  assert.equal(nextCount, 2);
  assert.ok(keyedHeaders['RateLimit-Policy']);
});

test('attachSyncGateway throttles repeated failed private access-key attempts on join-document', async () => {
  const docId = '507f1f77bcf86cd799439044';
  const { salt, hash } = hashAccessKey('correct-private-key');
  const mockDocumentModel = {
    findById() {
      return {
        select() {
          return Promise.resolve({
            _id: docId,
            title: 'Private Throttled Spec',
            visibility: 'private',
            accessSalt: salt,
            accessKeyHash: hash,
            version: 1,
            rootBlocks: [],
            markModified() {},
            async save() {},
          });
        },
      };
    },
  };

  const httpServer = http.createServer();
  const gateway = attachSyncGateway(httpServer, {
    DocumentModel: mockDocumentModel,
    persistDebounceMs: 60_000,
    maxFailedAuthAttempts: 2,
    authWindowMs: 60_000,
  });

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  const client = ioClient(`http://127.0.0.1:${port}`, { transports: ['websocket'] });

  try {
    await new Promise((resolve) => client.once('connect', resolve));

    const attemptJoin = (accessKey) =>
      new Promise((resolve) => {
        const onErr = (err) => {
          client.off('yjs:init', onInit);
          resolve({ ok: false, err });
        };
        const onInit = (init) => {
          client.off('sync:error', onErr);
          resolve({ ok: true, init });
        };
        client.once('sync:error', onErr);
        client.once('yjs:init', onInit);
        client.emit('join-document', {
          docId,
          accessKey,
          user: { userId: 'u-brute', name: 'Tester' },
        });
      });

    const first = await attemptJoin('wrong-1');
    assert.equal(first.ok, false);
    assert.equal(first.err.requiresKey, true);
    assert.match(first.err.error, /Access denied/);

    const second = await attemptJoin('wrong-2');
    assert.equal(second.ok, false);
    assert.equal(second.err.requiresKey, true);
    assert.match(second.err.error, /Access denied/);

    // Third attempt (even with a candidate key) is blocked by the socket auth throttle.
    const third = await attemptJoin('correct-private-key');
    assert.equal(third.ok, false);
    assert.equal(third.err.requiresKey, true);
    assert.equal(third.err.error, 'Too many access attempts. Please try again later.');
  } finally {
    for (const room of gateway.rooms.values()) {
      if (room.persistTimer) {
        clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      room.ydoc.destroy();
    }
    gateway.rooms.clear();
    client.disconnect();
    gateway.io.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('sanitizeYDocAst repairs invalid CRDT block types, nesting violations, heading levels, and duplicate/dangling IDs', () => {
  const ydoc = new Y.Doc();
  const headingId = uuidv4();
  const codeId = uuidv4();
  const listId = uuidv4();
  const badListChildId = uuidv4();
  const strayListItemId = uuidv4();
  const evilTypeId = uuidv4();

  ydoc.transact(() => {
    const yMeta = ydoc.getMap('meta');
    const yNodes = ydoc.getMap('nodes');
    const yRootIds = ydoc.getArray('rootIds');
    yMeta.set('title', 'Structural CRDT Guard');

    const makeRawNode = (storedBlockId, type, content, attrs = {}, childIds = [], parentId = null) => {
      const yNode = new Y.Map();
      yNode.set('blockId', storedBlockId);
      yNode.set('type', type);
      yNode.set('parentId', parentId);
      const yContent = new Y.Text();
      yContent.insert(0, content);
      yNode.set('content', yContent);
      const yAttrs = new Y.Map();
      for (const [k, v] of Object.entries(attrs)) {
        yAttrs.set(k, v);
      }
      yNode.set('attributes', yAttrs);
      const yChildren = new Y.Array();
      if (childIds.length > 0) yChildren.insert(0, childIds);
      yNode.set('children', yChildren);
      return yNode;
    };

    yNodes.set(headingId, makeRawNode('wrong-block-id', 'heading', 'Section', { level: 99 }, [], 'wrong-parent'));
    yNodes.set(codeId, makeRawNode(codeId, 'code', 'const ok = 1;', { language: 'javascript' }, [headingId]));
    yNodes.set(badListChildId, makeRawNode(badListChildId, 'paragraph', 'Coerced item', {}, [], 'wrong-list-parent'));
    yNodes.set(listId, makeRawNode(listId, 'list', '', {}, [badListChildId, 'not-a-uuid', badListChildId]));
    yNodes.set(strayListItemId, makeRawNode(strayListItemId, 'list-item', 'Stray item'));
    yNodes.set(evilTypeId, makeRawNode(evilTypeId, '<script>evil</script>', 'Fallback paragraph'));

    yRootIds.insert(0, [
      'missing-node-id',
      headingId,
      codeId,
      listId,
      strayListItemId,
      evilTypeId,
      headingId,
    ]);
  }, 'remote');

  const changed = sanitizeYDocAst(ydoc, 'server-sanitize');
  assert.equal(changed, true);

  const extracted = extractAstFromYDoc(ydoc);
  assert.doesNotThrow(() => validateAndNormalizeAst(extracted.rootBlocks));
  assert.equal(extracted.rootBlocks.length, 5);
  assert.equal(extracted.rootBlocks[0].blockId, headingId);
  assert.equal(extracted.rootBlocks[0].attributes.level, 1);
  assert.equal(extracted.rootBlocks[0].parentId, null);
  assert.deepEqual(extracted.rootBlocks[1].children, []);
  assert.equal(extracted.rootBlocks[2].children.length, 1);
  assert.equal(extracted.rootBlocks[2].children[0].type, 'list-item');
  assert.equal(extracted.rootBlocks[2].children[0].parentId, listId);
  assert.equal(extracted.rootBlocks[3].type, 'paragraph');
  assert.equal(extracted.rootBlocks[4].type, 'paragraph');

  // Re-running on repaired CRDT document must be idempotent.
  assert.equal(sanitizeYDocAst(ydoc, 'server-sanitize'), false);
  ydoc.destroy();
});

test('attachSyncGateway revokeRoomAccess evicts connected sockets, clears locks, and destroys room state', async () => {
  const docId = '507f1f77bcf86cd799439055';
  const blockId = uuidv4();
  const mockDocumentModel = {
    findById() {
      return {
        select() {
          return Promise.resolve({
            _id: docId,
            title: 'Revocable Spec',
            visibility: 'workspace',
            version: 1,
            rootBlocks: [
              {
                blockId,
                type: 'paragraph',
                content: 'Sensitive draft',
                attributes: {},
                parentId: null,
                order: 0,
                children: [],
              },
            ],
            markModified() {},
            async save() {},
          });
        },
      };
    },
  };

  const httpServer = http.createServer();
  const gateway = attachSyncGateway(httpServer, {
    DocumentModel: mockDocumentModel,
    persistDebounceMs: 60_000,
  });

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  const client = ioClient(`http://127.0.0.1:${port}`, { transports: ['websocket'] });

  try {
    await new Promise((resolve) => client.once('connect', resolve));
    const initPromise = new Promise((resolve) => client.once('yjs:init', resolve));
    client.emit('join-document', { docId, user: { userId: 'u-rev', name: 'Analyst' } });
    await initPromise;

    const lockPromise = new Promise((resolve) => client.once('locks:state', resolve));
    client.emit('block:lock', { blockId });
    const lockPayload = await lockPromise;
    assert.ok(lockPayload.locks[blockId]);

    const errorPromise = new Promise((resolve) => client.once('sync:error', resolve));
    const revokedCount = gateway.revokeRoomAccess(docId, {
      reason: 'Access credentials updated; re-authentication required',
      requiresKey: true,
    });
    assert.equal(revokedCount, 1);

    const syncErr = await errorPromise;
    assert.equal(syncErr.requiresKey, true);
    assert.equal(syncErr.error, 'Access credentials updated; re-authentication required');
    assert.equal(gateway.rooms.has(docId), false);
    assert.deepEqual(gateway.lockManager.getRoomLocks(docId), {});

    // Subsequent events from the evicted socket must not recreate the room or acquire locks.
    client.emit('block:lock', { blockId });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(gateway.rooms.has(docId), false);
    assert.deepEqual(gateway.lockManager.getRoomLocks(docId), {});
  } finally {
    for (const room of gateway.rooms.values()) {
      if (room.persistTimer) {
        clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      room.ydoc.destroy();
    }
    gateway.rooms.clear();
    client.disconnect();
    gateway.io.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('buildMongoConnectOptions defaults missing path to syncdoc while honoring explicit DB names', () => {
  const noDbOpts = buildMongoConnectOptions(
    'mongodb+srv://user:pass@cluster0.example.mongodb.net/?retryWrites=true'
  );
  assert.equal(noDbOpts.dbName, 'syncdoc');

  const explicitDbOpts = buildMongoConnectOptions(
    'mongodb://127.0.0.1:27017/syncdoc_test_suite'
  );
  assert.equal(explicitDbOpts.dbName, undefined);
});

test('app sets trust proxy, normalizes CORS origins, reports DB readiness, and returns 503 when disconnected', async () => {
  const prevOrigin = process.env.CLIENT_ORIGIN;
  const prevMongoUri = process.env.MONGO_URI;
  process.env.CLIENT_ORIGIN = 'https://syncdoc.vercel.app/, https://preview.vercel.app/';
  delete process.env.MONGO_URI;

  assert.equal(app.get('trust proxy'), 1);
  const origins = getAllowedOrigins();
  assert.equal(origins.includes('https://syncdoc.vercel.app'), true);
  assert.equal(origins.includes('https://preview.vercel.app'), true);

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: {
        Origin: 'https://syncdoc.vercel.app',
        'X-Forwarded-For': '203.0.113.50',
      },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(
      healthRes.headers.get('access-control-expose-headers'),
      'Content-Disposition'
    );
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.dbConnected, false);

    const docsRes = await fetch(`http://127.0.0.1:${port}/api/documents`, {
      headers: { 'X-Forwarded-For': '203.0.113.50' },
    });
    assert.equal(docsRes.status, 503);
    const docsJson = await docsRes.json();
    assert.match(docsJson.error, /Database connection unavailable/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevOrigin === undefined) delete process.env.CLIENT_ORIGIN;
    else process.env.CLIENT_ORIGIN = prevOrigin;
    if (prevMongoUri === undefined) delete process.env.MONGO_URI;
    else process.env.MONGO_URI = prevMongoUri;
  }
});

test('sanitizeCodeText blocks nested tag/URI reconstruction and sanitizeAstBlocks guards circular AST references', () => {
  assert.equal(
    sanitizeCodeText('<scr<script>ipt>alert(1)</script>const ok: Array<string> = [];'),
    'alert(1)const ok: Array<string> = [];'
  );
  assert.equal(
    sanitizeCodeText('<scrjavascript:ipt>steal()</script><ifra<iframe>me src=x></iframe>'),
    'steal()'
  );

  const cyclicNode = {
    blockId: uuidv4(),
    type: 'callout',
    content: '<script>xss()</script>Cycle root',
    attributes: { accessKeyHash: 'secret', note: '<b>safe</b>' },
    parentId: null,
    order: 0,
    children: [],
  };
  cyclicNode.children.push(cyclicNode);

  assert.doesNotThrow(() => sanitizeAstBlocks([cyclicNode]));
  assert.equal(cyclicNode.content, 'Cycle root');
  assert.deepEqual(cyclicNode.attributes, { note: 'safe' });
  assert.throws(() => validateAndNormalizeAst([cyclicNode]), /Circular/);
});

test('sanitizeYDocAst scrubs hidden/operator keys from yMeta and syncGateway sanitizes block lock IDs', async () => {
  const ydoc = new Y.Doc();
  const blockId = uuidv4();
  ydoc.transact(() => {
    const yMeta = ydoc.getMap('meta');
    yMeta.set('title', 'Hardened Spec');
    yMeta.set('accessKeyHash', 'leaked-hash');
    yMeta.set('accessSalt', 'leaked-salt');
    yMeta.set('$where', '1 == 1');
  }, 'remote');

  assert.equal(sanitizeYDocAst(ydoc, 'server-sanitize'), true);
  assert.equal(ydoc.getMap('meta').get('title'), 'Hardened Spec');
  assert.equal(ydoc.getMap('meta').has('accessKeyHash'), false);
  assert.equal(ydoc.getMap('meta').has('accessSalt'), false);
  assert.equal(ydoc.getMap('meta').has('$where'), false);
  assert.equal(sanitizeYDocAst(ydoc, 'server-sanitize'), false);
  ydoc.destroy();

  const docId = '507f1f77bcf86cd799439066';
  const mockDocumentModel = {
    findById() {
      return {
        select() {
          return Promise.resolve({
            _id: docId,
            title: 'Lock Guard Spec',
            visibility: 'workspace',
            version: 1,
            rootBlocks: [
              {
                blockId,
                type: 'paragraph',
                content: 'Body',
                attributes: {},
                parentId: null,
                order: 0,
                children: [],
              },
            ],
            markModified() {},
            async save() {},
          });
        },
      };
    },
  };

  const httpServer = http.createServer();
  const gateway = attachSyncGateway(httpServer, {
    DocumentModel: mockDocumentModel,
    persistDebounceMs: 60_000,
  });

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  const client = ioClient(`http://127.0.0.1:${port}`, { transports: ['websocket'] });

  try {
    await new Promise((resolve) => client.once('connect', resolve));
    const initPromise = new Promise((resolve) => client.once('yjs:init', resolve));
    client.emit('join-document', { docId, user: { userId: 'u-lock', name: 'Tester' } });
    await initPromise;

    client.emit('block:lock', { blockId: '<script>alert(1)</script>' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(gateway.lockManager.getRoomLocks(docId), {});

    const lockPromise = new Promise((resolve) => client.once('locks:state', resolve));
    client.emit('block:lock', { blockId: `<b>${blockId}</b>` });
    const lockPayload = await lockPromise;
    assert.ok(lockPayload.locks[blockId]);
  } finally {
    for (const room of gateway.rooms.values()) {
      if (room.persistTimer) {
        clearTimeout(room.persistTimer);
        room.persistTimer = null;
      }
      room.ydoc.destroy();
    }
    gateway.rooms.clear();
    client.disconnect();
    gateway.io.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});
