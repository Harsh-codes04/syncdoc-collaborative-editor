import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { v4 as uuidv4 } from 'uuid';
import { BlockLockManager } from '../src/realtime/blockLockManager.js';
import { extractAstFromYDoc, populateYDocFromAst } from '../src/realtime/yjsAstBridge.js';
import { hasDangerousKey, stripDangerousKeys } from '../src/middleware/security.js';
import {
  hashAccessKey,
  sanitizeAstBlocks,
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
