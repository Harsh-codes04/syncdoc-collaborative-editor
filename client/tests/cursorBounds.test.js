import test from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_TYPES, createBlockNode } from '../src/types/ast.js';
import {
  clampSelectionBounds,
  classifyAstBlockBlur,
  computeGlobalSelectionBounds,
  computeLineAndColumn,
  computeVerticalMoveOffset,
  createNodeSelectionState,
  findAstNodeLocation,
  flattenAstNodes,
  formatAstPathLabel,
  formatSelectionRangeLabel,
  getAdjacentAstNodeTarget,
  getAstBlockIdFromElement,
  getAstBoundaryNodeTarget,
  getAstNavigationIntent,
  getAstOutlineButtonLabel,
  getAstOutlineNavigationTarget,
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

test('classifyAstBlockBlur preserves same-block toolbar focus, ignores child blurs, and detects editor transitions', () => {
  const makeEl = (blockId, tagName = 'BUTTON') => ({
    tagName,
    closest(selector) {
      if (selector !== '[data-block-id]' || !blockId) return null;
      return {
        getAttribute(attr) {
          return attr === 'data-block-id' ? blockId : null;
        },
      };
    },
  });

  assert.equal(getAstBlockIdFromElement(null), null);
  assert.equal(getAstBlockIdFromElement(makeEl('block-a', 'TEXTAREA')), 'block-a');

  // Moving from block-a textarea to block-a toolbar button keeps lock & active selection.
  assert.deepEqual(
    classifyAstBlockBlur('block-a', makeEl('block-a', 'TEXTAREA'), makeEl('block-a', 'BUTTON')),
    { shouldBlur: false, targetBlockId: 'block-a', isTargetTextarea: false }
  );

  // Bubbled blur originating inside nested child block-child is ignored by parent block-a.
  assert.deepEqual(
    classifyAstBlockBlur('block-a', makeEl('block-child', 'TEXTAREA'), null),
    { shouldBlur: false, targetBlockId: null, isTargetTextarea: false }
  );

  // Moving to another block's textarea triggers blur with isTargetTextarea=true to avoid presence flicker.
  assert.deepEqual(
    classifyAstBlockBlur('block-a', makeEl('block-a', 'TEXTAREA'), makeEl('block-b', 'TEXTAREA')),
    { shouldBlur: true, targetBlockId: 'block-b', isTargetTextarea: true }
  );

  // Moving outside all AST blocks (e.g., title input or outline) clears active selection cleanly.
  assert.deepEqual(
    classifyAstBlockBlur('block-a', makeEl('block-a', 'BUTTON'), makeEl(null, 'INPUT')),
    { shouldBlur: true, targetBlockId: null, isTargetTextarea: false }
  );
});

test('getAstOutlineNavigationTarget and getAstOutlineButtonLabel support keyboard outline traversal and a11y labels', () => {
  const { tree, h1, callout, nestedPara, list, item1, item2 } = buildSampleTree();

  // ArrowDown traverses pre-order across root, nested child, list container, and list items.
  assert.deepEqual(getAstOutlineNavigationTarget(tree, callout.blockId, 'ArrowDown'), {
    blockId: nestedPara.blockId,
    nodeType: BLOCK_TYPES.PARAGRAPH,
    pathIndices: [1, 0],
    depth: 1,
  });
  assert.equal(
    getAstOutlineNavigationTarget(tree, nestedPara.blockId, 'ArrowDown').blockId,
    list.blockId
  );
  assert.equal(
    getAstOutlineNavigationTarget(tree, list.blockId, 'ArrowDown').blockId,
    item1.blockId
  );

  // ArrowUp and boundary keys Home / End.
  assert.equal(
    getAstOutlineNavigationTarget(tree, item1.blockId, 'ArrowUp').blockId,
    list.blockId
  );
  assert.equal(getAstOutlineNavigationTarget(tree, h1.blockId, 'ArrowUp'), null);
  assert.equal(getAstOutlineNavigationTarget(tree, item2.blockId, 'ArrowDown'), null);
  assert.equal(getAstOutlineNavigationTarget(tree, nestedPara.blockId, 'Home').blockId, h1.blockId);
  assert.equal(getAstOutlineNavigationTarget(tree, h1.blockId, 'End').blockId, item2.blockId);
  assert.equal(getAstOutlineNavigationTarget(tree, h1.blockId, 'Tab'), null);
  assert.equal(getAstOutlineNavigationTarget([], h1.blockId, 'Home'), null);

  // Accessible labels reflect exact node type, path, preview, and active bounds.
  const collapsedSel = createNodeSelectionState(tree, nestedPara.blockId, 11, 11);
  assert.equal(
    getAstOutlineButtonLabel(nestedPara, [1, 0], collapsedSel),
    'Section 2.1, paragraph: Line one Line two, cursor at line 2 column 3'
  );
  const rangeSel = createNodeSelectionState(tree, h1.blockId, 0, 12, 'forward');
  assert.equal(
    getAstOutlineButtonLabel(h1, [0], rangeSel),
    'Section 1, heading: Architecture Spec, selected characters 0 to 12'
  );
  assert.equal(getAstOutlineButtonLabel(list, [2], null), 'Section 3, list: empty');
});

test('clampSelectionBounds and formatSelectionRangeLabel track multi-line selection spans accurately', () => {
  const { tree, nestedPara } = buildSampleTree();
  nestedPara.content = 'Line one\nLine two\nLine three';

  const collapsed = clampSelectionBounds(nestedPara.content, 11, 11, 'none');
  assert.equal(collapsed.startLine, 2);
  assert.equal(collapsed.startColumn, 3);
  assert.equal(collapsed.endLine, 2);
  assert.equal(collapsed.endColumn, 3);
  assert.equal(collapsed.selectedLineCount, 0);
  assert.equal(collapsed.lineCount, 3);
  assert.equal(formatSelectionRangeLabel(collapsed), 'Ln 2, Col 3');

  const singleLineRange = clampSelectionBounds(nestedPara.content, 9, 13, 'forward');
  assert.equal(singleLineRange.selectedLineCount, 1);
  assert.equal(formatSelectionRangeLabel(singleLineRange), 'Ln 2, Col 5');

  const backwardMultiLine = createNodeSelectionState(tree, nestedPara.blockId, 24, 5, 'backward');
  assert.equal(backwardMultiLine.start, 5);
  assert.equal(backwardMultiLine.end, 24);
  assert.equal(backwardMultiLine.direction, 'backward');
  assert.equal(backwardMultiLine.startLine, 1);
  assert.equal(backwardMultiLine.startColumn, 6);
  assert.equal(backwardMultiLine.endLine, 3);
  assert.equal(backwardMultiLine.endColumn, 7);
  assert.equal(backwardMultiLine.selectedLineCount, 3);
  assert.equal(backwardMultiLine.lineCount, 3);
  assert.equal(
    formatSelectionRangeLabel(backwardMultiLine),
    'Ln 1:6\u20133:7 (3 lines)'
  );
  assert.equal(formatSelectionRangeLabel(null), '');

  assert.equal(
    getAstOutlineButtonLabel(nestedPara, [1, 0], backwardMultiLine),
    'Section 2.1, paragraph: Line one Line two Line three, selected characters 5 to 24 across lines 1 to 3'
  );

  // Reconciling after a remote multi-line insert updates start/end lines and span count.
  const nextTree = structuredClone(tree);
  nextTree[1].children[0].content = 'Header\nLine one\nLine two\nLine three';
  const reconciled = reconcileSelectionAfterAstChange(backwardMultiLine, nextTree, tree);
  assert.equal(reconciled.startLine, 2);
  assert.equal(reconciled.endLine, 4);
  assert.equal(reconciled.selectedLineCount, 3);
  assert.equal(reconciled.lineCount, 4);

  const emptyBounds = clampSelectionBounds('', 0, 0);
  assert.equal(emptyBounds.lineCount, 1);
  assert.equal(emptyBounds.selectedLineCount, 0);
});
