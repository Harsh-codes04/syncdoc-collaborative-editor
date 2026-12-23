import test from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_TYPES, createBlockNode } from '../src/types/ast.js';
import {
  clampSelectionBounds,
  computeGlobalSelectionBounds,
  computeLineAndColumn,
  computeVerticalMoveOffset,
  createNodeSelectionState,
  findAstNodeLocation,
  flattenAstNodes,
  formatAstPathLabel,
  getAdjacentAstNodeTarget,
  getAstBoundaryNodeTarget,
  getAstNavigationIntent,
  getPostDeleteFocusTarget,
  reconcileSelectionAfterAstChange,
  remapOffsetForTextDiff,
  resolveEditableNodeTarget,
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

test('shouldMoveAcrossAstNode supports Ctrl/Cmd+Home/End boundary shortcuts without hijacking Shift/Ctrl arrows', () => {
  assert.equal(shouldMoveAcrossAstNode('Hello', 2, 4, 'Home', { ctrlKey: true }), 'first');
  assert.equal(shouldMoveAcrossAstNode('Hello', 0, 0, 'End', { metaKey: true }), 'last');
  assert.equal(shouldMoveAcrossAstNode('Hello', 0, 0, 'ArrowLeft', { shiftKey: true }), null);
  assert.equal(shouldMoveAcrossAstNode('Hello', 5, 5, 'ArrowRight', { ctrlKey: true }), null);

  const { tree, h1, item2 } = buildSampleTree();
  assert.deepEqual(getAstBoundaryNodeTarget(tree, 'first'), {
    blockId: h1.blockId,
    offset: 0,
    pathIndices: [0],
    depth: 0,
  });
  assert.deepEqual(getAstBoundaryNodeTarget(tree, 'last'), {
    blockId: item2.blockId,
    offset: item2.content.length,
    pathIndices: [2, 1],
    depth: 1,
  });
  assert.equal(getAstBoundaryNodeTarget([], 'first'), null);
  assert.equal(getAstBoundaryNodeTarget(tree, 'middle'), null);
});

test('computeGlobalSelectionBounds tracks document-wide offsets and ancestor types across nested AST nodes', () => {
  const { tree, h1, callout, nestedPara, list, item2 } = buildSampleTree();

  const totalExpected =
    h1.content.length +
    callout.content.length +
    nestedPara.content.length +
    'First item'.length +
    item2.content.length;

  const nestedSel = createNodeSelectionState(tree, nestedPara.blockId, 5, 8, 'forward');
  const nestedGlobal = computeGlobalSelectionBounds(tree, nestedSel);
  const expectedOffsetBefore = h1.content.length + callout.content.length;

  assert.deepEqual(nestedGlobal, {
    globalStart: expectedOffsetBefore + 5,
    globalEnd: expectedOffsetBefore + 8,
    totalCharacters: totalExpected,
    ancestorTypes: [BLOCK_TYPES.CALLOUT, BLOCK_TYPES.PARAGRAPH],
  });

  const lastSel = createNodeSelectionState(tree, item2.blockId, item2.content.length);
  const lastGlobal = computeGlobalSelectionBounds(tree, lastSel);
  assert.equal(lastGlobal.globalStart, totalExpected);
  assert.equal(lastGlobal.globalEnd, totalExpected);
  assert.deepEqual(lastGlobal.ancestorTypes, [BLOCK_TYPES.LIST, BLOCK_TYPES.LIST_ITEM]);

  // Non-editable list container computes offset cleanly without counting container text.
  const listGlobal = computeGlobalSelectionBounds(tree, { blockId: list.blockId, start: 0, end: 0 });
  assert.equal(
    listGlobal.globalStart,
    h1.content.length + callout.content.length + nestedPara.content.length
  );
  assert.equal(computeGlobalSelectionBounds(tree, null), null);
});

test('resolveEditableNodeTarget and getPostDeleteFocusTarget preserve keyboard focus across AST containers and deletions', () => {
  const { tree, h1, callout, nestedPara, list, item1, item2 } = buildSampleTree();

  // Clicking a list container in the outline resolves to its first editable list-item.
  assert.deepEqual(resolveEditableNodeTarget(tree, list.blockId), {
    blockId: item1.blockId,
    offset: 0,
    pathIndices: [2, 0],
    depth: 1,
  });
  assert.deepEqual(resolveEditableNodeTarget(tree, callout.blockId), {
    blockId: callout.blockId,
    offset: 0,
    pathIndices: [1],
    depth: 0,
  });
  const emptyList = createBlockNode(BLOCK_TYPES.LIST, null, 0);
  assert.equal(resolveEditableNodeTarget([emptyList], emptyList.blockId), null);

  // Deleting a container skips its entire deleted subtree and focuses the preceding editable node.
  const afterDeleteCallout = getPostDeleteFocusTarget(tree, callout.blockId);
  assert.deepEqual(afterDeleteCallout, {
    blockId: h1.blockId,
    offset: h1.content.length,
    pathIndices: [0],
    depth: 0,
  });

  // Deleting the first node transfers focus to the next surviving editable node at offset 0.
  const afterDeleteFirst = getPostDeleteFocusTarget(tree, h1.blockId);
  assert.deepEqual(afterDeleteFirst, {
    blockId: callout.blockId,
    offset: 0,
    pathIndices: [1],
    depth: 0,
  });

  // Deleting nestedPara moves focus back to its parent callout.
  const afterDeleteNested = getPostDeleteFocusTarget(tree, nestedPara.blockId);
  assert.equal(afterDeleteNested.blockId, callout.blockId);
  assert.equal(afterDeleteNested.offset, callout.content.length);

  // Deleting item2 moves focus to item1 end; deleting the sole remaining node returns null.
  assert.equal(getPostDeleteFocusTarget(tree, item2.blockId).blockId, item1.blockId);
  assert.equal(getPostDeleteFocusTarget([h1], h1.blockId), null);
});

test('computeVerticalMoveOffset and getAstNavigationIntent support column-aware vertical AST navigation', () => {
  // Single-line and multi-line target offsets clamp cleanly to the target line length.
  assert.equal(computeVerticalMoveOffset('Alpha\nBeta Gamma', 'first', 3), 2);
  assert.equal(computeVerticalMoveOffset('Alpha\nBeta Gamma', 'first', 99), 5);
  assert.equal(computeVerticalMoveOffset('Alpha\nBeta Gamma', 'last', 5), 10);
  assert.equal(computeVerticalMoveOffset('Alpha\nBeta Gamma', 'last', 99), 16);
  assert.equal(computeVerticalMoveOffset('', 'last', 10), 0);

  // Intent distinguishes vertical column transitions from horizontal and boundary jumps.
  assert.deepEqual(getAstNavigationIntent('Line one\nLine two', 4, 4, 'ArrowUp'), {
    direction: 'prev',
    axis: 'vertical',
    column: 5,
  });
  assert.deepEqual(getAstNavigationIntent('Line one\nLine two', 13, 13, 'ArrowDown'), {
    direction: 'next',
    axis: 'vertical',
    column: 5,
  });
  assert.deepEqual(getAstNavigationIntent('Line one', 0, 0, 'ArrowLeft'), {
    direction: 'prev',
    axis: 'horizontal',
    column: null,
  });
  assert.deepEqual(getAstNavigationIntent('Line one', 8, 8, 'ArrowRight'), {
    direction: 'next',
    axis: 'horizontal',
    column: null,
  });
  assert.deepEqual(getAstNavigationIntent('Line one', 3, 5, 'Home', { ctrlKey: true }), {
    direction: 'first',
    axis: 'boundary',
    column: 1,
  });

  // Sticky column navigation preserves column across a short/empty intermediate AST block.
  const { tree, h1, callout, nestedPara, item1 } = buildSampleTree();
  // nestedPara is 'Line one\nLine two'. Moving down at col 7 lands on item1 ('First item') at offset 6.
  const downToItem1 = getAdjacentAstNodeTarget(tree, nestedPara.blockId, 'next', {
    axis: 'vertical',
    preferredColumn: 7,
  });
  assert.deepEqual(downToItem1, {
    blockId: item1.blockId,
    offset: 6,
    pathIndices: [2, 0],
    depth: 1,
  });

  // Moving up from nestedPara at col 8 lands on callout ('Security Note') at offset 7.
  const upToCallout = getAdjacentAstNodeTarget(tree, nestedPara.blockId, 'prev', {
    axis: 'vertical',
    preferredColumn: 8,
  });
  assert.equal(upToCallout.blockId, callout.blockId);
  assert.equal(upToCallout.offset, 7);

  // Moving up from callout with sticky col 12 through a short block lands at col 12 in h1 ('Architecture Spec').
  callout.content = 'Hi';
  const upPastShort = getAdjacentAstNodeTarget(tree, nestedPara.blockId, 'prev', {
    axis: 'vertical',
    preferredColumn: 12,
  });
  assert.equal(upPastShort.blockId, callout.blockId);
  assert.equal(upPastShort.offset, 2);

  const upToH1 = getAdjacentAstNodeTarget(tree, callout.blockId, 'prev', {
    axis: 'vertical',
    preferredColumn: 12,
  });
  assert.equal(upToH1.blockId, h1.blockId);
  assert.equal(upToH1.offset, 11);
  assert.equal(h1.content[upToH1.offset], 'e');
});
