import test from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_TYPES, createBlockNode } from '../src/types/ast.js';
import {
  clampSelectionBounds,
  computeLineAndColumn,
  createNodeSelectionState,
  findAstNodeLocation,
  flattenAstNodes,
  formatAstPathLabel,
  getAdjacentAstNodeTarget,
  reconcileSelectionAfterAstChange,
  remapOffsetForTextDiff,
  shouldMoveAcrossAstNode,
} from '../src/types/cursorBounds.js';

function buildSampleTree() {
  const h1 = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  h1.content = 'Architecture Spec';

  const callout = createBlockNode(BLOCK_TYPES.CALLOUT, null, 1);
  callout.content = 'Security Note';

  const nestedPara = createBlockNode(BLOCK_TYPES.PARAGRAPH, callout.blockId, 0);
  nestedPara.content = 'Line one\nLine two';
  callout.children = [nestedPara];

  const list = createBlockNode(BLOCK_TYPES.LIST, null, 2);
  const item1 = createBlockNode(BLOCK_TYPES.LIST_ITEM, list.blockId, 0);
  item1.content = 'First item';
  const item2 = createBlockNode(BLOCK_TYPES.LIST_ITEM, list.blockId, 1);
  item2.content = 'Second item';
  list.children = [item1, item2];

  return {
    tree: [h1, callout, list],
    h1,
    callout,
    nestedPara,
    list,
    item1,
    item2,
  };
}

test('flattenAstNodes and findAstNodeLocation compute structural paths and depths', () => {
  const { tree, nestedPara, item2 } = buildSampleTree();

  const flattened = flattenAstNodes(tree);
  assert.equal(flattened.length, 6);

  const nestedLoc = findAstNodeLocation(tree, nestedPara.blockId);
  assert.ok(nestedLoc);
  assert.deepEqual(nestedLoc.pathIndices, [1, 0]);
  assert.equal(formatAstPathLabel(nestedLoc.pathIndices), '2.1');
  assert.equal(nestedLoc.depth, 1);
  assert.equal(nestedLoc.flatIndex, 2);
  assert.equal(nestedLoc.totalNodes, 6);

  const item2Loc = findAstNodeLocation(tree, item2.blockId);
  assert.deepEqual(item2Loc.pathIndices, [2, 1]);
  assert.equal(formatAstPathLabel(item2Loc.pathIndices), '3.2');
  assert.equal(findAstNodeLocation(tree, 'non-existent'), null);
});

test('clampSelectionBounds and computeLineAndColumn normalize reversed and out-of-range bounds', () => {
  const content = 'Alpha\nBeta Gamma';
  const bounds = clampSelectionBounds(content, 10, 6, 'none');

  assert.equal(bounds.start, 6);
  assert.equal(bounds.end, 10);
  assert.equal(bounds.direction, 'backward');
  assert.equal(bounds.caretOffset, 6);
  assert.equal(bounds.isCollapsed, false);
  assert.equal(bounds.selectionLength, 4);
  assert.equal(bounds.line, 2);
  assert.equal(bounds.column, 1);

  const clampedOverflow = clampSelectionBounds('Short', -5, 999, 'forward');
  assert.equal(clampedOverflow.start, 0);
  assert.equal(clampedOverflow.end, 5);
  assert.equal(clampedOverflow.caretOffset, 5);
  assert.deepEqual(computeLineAndColumn(content, 9), { line: 2, column: 4 });
});

test('createNodeSelectionState and reconcileSelectionAfterAstChange preserve bounds across CRDT edits', () => {
  const { tree, nestedPara, h1 } = buildSampleTree();
  const initialSelection = createNodeSelectionState(tree, nestedPara.blockId, 5, 8, 'forward');

  assert.equal(initialSelection.nodeType, BLOCK_TYPES.PARAGRAPH);
  assert.deepEqual(initialSelection.pathIndices, [1, 0]);
  assert.equal(initialSelection.start, 5);
  assert.equal(initialSelection.end, 8);

  const nextTree = structuredClone(tree);
  nextTree[1].children[0].content = 'Intro: Line one\nLine two';

  const reconciled = reconcileSelectionAfterAstChange(initialSelection, nextTree, tree);
  assert.equal(reconciled.start, 12);
  assert.equal(reconciled.end, 15);
  assert.equal(nextTree[1].children[0].content.slice(reconciled.start, reconciled.end), 'one');

  // If the active node is deleted, selection clears cleanly.
  const withoutCallout = [nextTree[0], nextTree[2]];
  assert.equal(reconcileSelectionAfterAstChange(reconciled, withoutCallout, nextTree), null);

  // Remap handles insertions after the caret without shifting the caret.
  assert.equal(remapOffsetForTextDiff(4, h1.content, `${h1.content} v2`), 4);
});

test('shouldMoveAcrossAstNode and getAdjacentAstNodeTarget navigate across editable AST nodes', () => {
  const { tree, h1, callout, nestedPara, item1, item2 } = buildSampleTree();

  // Multi-line block: ArrowUp on line 1 moves prev; on line 2 stays in block.
  assert.equal(shouldMoveAcrossAstNode('Line one\nLine two', 3, 3, 'ArrowUp'), 'prev');
  assert.equal(shouldMoveAcrossAstNode('Line one\nLine two', 12, 12, 'ArrowUp'), null);
  assert.equal(shouldMoveAcrossAstNode('Line one\nLine two', 12, 12, 'ArrowDown'), 'next');
  assert.equal(shouldMoveAcrossAstNode('Line one\nLine two', 3, 3, 'ArrowDown'), null);

  // Non-collapsed selection never crosses nodes on arrow key.
  assert.equal(shouldMoveAcrossAstNode('Hello', 0, 2, 'ArrowLeft'), null);
  assert.equal(shouldMoveAcrossAstNode('Hello', 0, 0, 'ArrowLeft'), 'prev');
  assert.equal(shouldMoveAcrossAstNode('Hello', 5, 5, 'ArrowRight'), 'next');

  // Jumping forward from nestedPara skips the non-editable list container and lands on item1.
  const nextFromNested = getAdjacentAstNodeTarget(tree, nestedPara.blockId, 'next');
  assert.deepEqual(nextFromNested, {
    blockId: item1.blockId,
    offset: 0,
    pathIndices: [2, 0],
    depth: 1,
  });

  // Jumping backward from item2 lands at the end of item1.
  const prevFromItem2 = getAdjacentAstNodeTarget(tree, item2.blockId, 'prev');
  assert.equal(prevFromItem2.blockId, item1.blockId);
  assert.equal(prevFromItem2.offset, item1.content.length);

  // Boundary checks at first and last editable nodes.
  assert.equal(getAdjacentAstNodeTarget(tree, h1.blockId, 'prev'), null);
  assert.equal(getAdjacentAstNodeTarget(tree, item2.blockId, 'next'), null);
  assert.equal(getAdjacentAstNodeTarget(tree, callout.blockId, 'next').blockId, nestedPara.blockId);
});
