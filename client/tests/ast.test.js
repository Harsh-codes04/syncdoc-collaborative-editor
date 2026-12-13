import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_TYPES,
  appendChildBlockInTree,
  countAstBlocks,
  createBlockNode,
  deleteBlockFromTree,
  insertBlockAfterInTree,
  updateBlockInTree,
} from '../src/types/ast.js';

test('updateBlockInTree preserves sibling references while updating target node', () => {
  const heading = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  const para = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 1);
  const tree = [heading, para];

  const updated = updateBlockInTree(tree, para.blockId, { content: 'Updated text' });

  assert.equal(updated[0], heading);
  assert.notEqual(updated[1], para);
  assert.equal(updated[1].content, 'Updated text');
});

test('insertBlockAfterInTree, appendChildBlockInTree, and deleteBlockFromTree maintain parentId and order', () => {
  const callout = createBlockNode(BLOCK_TYPES.CALLOUT, null, 0);
  const para = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 1);
  let tree = [callout, para];

  const inserted = createBlockNode(BLOCK_TYPES.CODE);
  tree = insertBlockAfterInTree(tree, callout.blockId, inserted);
  assert.equal(tree.length, 3);
  assert.equal(tree[1].blockId, inserted.blockId);
  assert.equal(tree[1].parentId, null);
  assert.equal(tree[1].order, 1);
  assert.equal(tree[2].order, 2);

  const child = createBlockNode(BLOCK_TYPES.PARAGRAPH);
  tree = appendChildBlockInTree(tree, callout.blockId, child);
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].parentId, callout.blockId);
  assert.equal(tree[0].children[0].order, 0);
  assert.equal(countAstBlocks(tree), 4);

  tree = deleteBlockFromTree(tree, inserted.blockId);
  assert.equal(tree.length, 2);
  assert.equal(tree[1].order, 1);
});
