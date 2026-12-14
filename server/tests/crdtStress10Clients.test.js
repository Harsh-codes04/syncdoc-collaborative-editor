import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { v4 as uuidv4 } from 'uuid';
import { BlockLockManager } from '../src/realtime/blockLockManager.js';
import { extractAstFromYDoc, populateYDocFromAst } from '../src/realtime/yjsAstBridge.js';
import { validateAndNormalizeAst } from '../src/utils/astValidator.js';
import { astToMarkdown, markdownToAst } from '../src/utils/markdownAstMapper.js';

test('10 concurrent CRDT clients resolve conflicting edits with zero data loss and converge identically', () => {
  const initialAst = markdownToAst([
    '# Distributed Engine Spec',
    '',
    'Base shared overview.',
  ].join('\n'));

  const clientCount = 10;
  const peers = Array.from({ length: clientCount }, (_, index) => ({
    index,
    userId: `peer-${index}`,
    name: `Engineer-${index}`,
    color: '#4f46e5',
    ydoc: new Y.Doc(),
    updates: [],
  }));

  const seedDoc = new Y.Doc();
  populateYDocFromAst(seedDoc, 'Distributed Engine Spec', initialAst, 'seed');
  const initialState = Y.encodeStateAsUpdate(seedDoc);
  seedDoc.destroy();

  for (const peer of peers) {
    Y.applyUpdate(peer.ydoc, initialState, 'init');
    peer.ydoc.on('update', (update, origin) => {
      if (origin === 'local') {
        peer.updates.push(update);
      }
    });
  }

  const lockManager = new BlockLockManager(10_000);
  const sharedParagraphId = initialAst[1].blockId;

  // Each of the 10 clients acquires an isolated lock on its own new block
  // while only peer-0 locks the existing shared paragraph.
  const sharedLock = lockManager.acquireLock('stress-doc', sharedParagraphId, 'sock-0', peers[0]);
  assert.equal(sharedLock.ok, true);
  for (let i = 1; i < clientCount; i += 1) {
    const denied = lockManager.acquireLock('stress-doc', sharedParagraphId, `sock-${i}`, peers[i]);
    assert.equal(denied.ok, false);
  }

  const insertedIds = peers.map(() => uuidv4());

  // Concurrent local edits on all 10 peers before any network sync occurs
  for (const peer of peers) {
    const newId = insertedIds[peer.index];
    const blockLock = lockManager.acquireLock('stress-doc', newId, `sock-${peer.index}`, peer);
    assert.equal(blockLock.ok, true);

    peer.ydoc.transact(() => {
      const yNode = new Y.Map();
      yNode.set('blockId', newId);
      yNode.set('type', peer.index % 2 === 0 ? 'paragraph' : 'code');
      yNode.set('parentId', null);

      const yText = new Y.Text();
      yText.insert(
        0,
        peer.index % 2 === 0
          ? `Concurrent note from Peer ${peer.index}`
          : `const peer${peer.index} = true;`
      );
      yNode.set('content', yText);

      const yAttrs = new Y.Map();
      if (peer.index % 2 === 1) {
        yAttrs.set('language', 'javascript');
      }
      yNode.set('attributes', yAttrs);
      yNode.set('children', new Y.Array());

      peer.ydoc.getMap('nodes').set(newId, yNode);
      peer.ydoc.getArray('rootIds').push([newId]);

      if (peer.index === 0) {
        const sharedText = peer.ydoc.getMap('nodes').get(sharedParagraphId).get('content');
        sharedText.insert(sharedText.length, ' Verified by Peer 0.');
      }
    }, 'local');
  }

  // Deliver updates across all 10 clients in opposite orderings to test commutativity
  for (const targetPeer of peers) {
    const orderedSources =
      targetPeer.index % 2 === 0 ? peers : [...peers].reverse();
    for (const sourcePeer of orderedSources) {
      if (sourcePeer.index === targetPeer.index) continue;
      for (const delta of sourcePeer.updates) {
        Y.applyUpdate(targetPeer.ydoc, delta, 'remote');
      }
    }
  }

  const referenceAst = extractAstFromYDoc(peers[0].ydoc);
  validateAndNormalizeAst(referenceAst.rootBlocks);

  assert.equal(referenceAst.rootBlocks.length, initialAst.length + clientCount);
  assert.equal(
    referenceAst.rootBlocks[1].content,
    'Base shared overview. Verified by Peer 0.'
  );

  for (const id of insertedIds) {
    assert.equal(
      referenceAst.rootBlocks.some((block) => block.blockId === id),
      true,
      `Missing concurrent block ${id}`
    );
  }

  for (let i = 1; i < clientCount; i += 1) {
    const peerAst = extractAstFromYDoc(peers[i].ydoc);
    assert.deepEqual(peerAst, referenceAst);
  }

  const exportedMd = astToMarkdown(referenceAst.rootBlocks);
  assert.match(exportedMd, /Concurrent note from Peer 0/);
  assert.match(exportedMd, /const peer9 = true;/);

  for (const peer of peers) {
    lockManager.releaseAllForSocket(`sock-${peer.index}`);
    peer.ydoc.destroy();
  }
  assert.deepEqual(lockManager.getRoomLocks('stress-doc'), {});
});
