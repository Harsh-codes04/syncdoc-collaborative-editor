import { BLOCK_TYPES } from './ast.js';

export const VALID_SELECTION_DIRECTIONS = new Set(['forward', 'backward', 'none']);

function defaultIsEditableNode(node) {
  return Boolean(node && node.type !== BLOCK_TYPES.LIST);
}

function toNodeTarget(entry, offset = 0) {
  return {
    blockId: entry.node.blockId,
    offset,
    pathIndices: entry.pathIndices,
    depth: entry.depth,
  };
}

/**
 * Flattens an AST tree into pre-order document sequence with structural paths.
 */
export function flattenAstNodes(rootBlocks = [], depth = 0, parentPath = [], parentPathIds = [], parentId = null) {
  const result = [];
  if (!Array.isArray(rootBlocks)) return result;

  rootBlocks.forEach((node, index) => {
    if (!node || typeof node !== 'object') return;
    const pathIndices = [...parentPath, index];
    const pathBlockIds = [...parentPathIds, node.blockId];
    result.push({
      node,
      pathIndices,
      pathBlockIds,
      depth,
      parentId,
      flatIndex: result.length,
    });

    if (Array.isArray(node.children) && node.children.length > 0) {
      const nested = flattenAstNodes(
        node.children,
        depth + 1,
        pathIndices,
        pathBlockIds,
        node.blockId
      );
      for (const entry of nested) {
        result.push({
          ...entry,
          flatIndex: result.length,
        });
      }
    }
  });

  return result;
}

export function findAstNodeLocation(rootBlocks = [], targetBlockId) {
  if (!targetBlockId) return null;
  const flattened = flattenAstNodes(rootBlocks);
  const match = flattened.find((entry) => entry.node.blockId === targetBlockId);
  if (!match) return null;
  return {
    ...match,
    totalNodes: flattened.length,
  };
}

export function formatAstPathLabel(pathIndices = []) {
  if (!Array.isArray(pathIndices) || pathIndices.length === 0) return '1';
  return pathIndices.map((idx) => idx + 1).join('.');
}

export function computeLineAndColumn(content = '', offset = 0) {
  const text = String(content ?? '');
  const clamped = Math.max(0, Math.min(text.length, Math.trunc(Number(offset) || 0)));
  const beforeCaret = text.slice(0, clamped);
  const lines = beforeCaret.split('\n');
  return {
    line: lines.length,
    column: lines[lines.length - 1].length + 1,
  };
}

function normalizeOffset(raw, maxLen) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(maxLen, Math.trunc(num)));
}

export function clampSelectionBounds(
  content = '',
  rawStart = 0,
  rawEnd = rawStart,
  direction = 'none'
) {
  const text = String(content ?? '');
  const maxLen = text.length;
  const parsedStart = normalizeOffset(rawStart, maxLen);
  const parsedEnd = normalizeOffset(rawEnd, maxLen);

  const start = Math.min(parsedStart, parsedEnd);
  const end = Math.max(parsedStart, parsedEnd);
  let normalizedDirection = VALID_SELECTION_DIRECTIONS.has(direction) ? direction : 'none';
  if (parsedStart > parsedEnd && normalizedDirection === 'none') {
    normalizedDirection = 'backward';
  }

  const caretOffset = normalizedDirection === 'backward' ? start : end;
  const { line, column } = computeLineAndColumn(text, caretOffset);
  const startPos = computeLineAndColumn(text, start);
  const endPos = computeLineAndColumn(text, end);
  const isCollapsed = start === end;
  const selectedLineCount = isCollapsed ? 0 : endPos.line - startPos.line + 1;
  const lineCount = text.split('\n').length;

  return {
    start,
    end,
    direction: normalizedDirection,
    caretOffset,
    isCollapsed,
    selectionLength: end - start,
    line,
    column,
    startLine: startPos.line,
    startColumn: startPos.column,
    endLine: endPos.line,
    endColumn: endPos.column,
    selectedLineCount,
    lineCount,
    contentLength: maxLen,
  };
}

/**
 * Formats active cursor or selection bounds for status bars and tooltips,
 * showing the full start/end line:column span when a selection covers multiple lines.
 */
export function formatSelectionRangeLabel(selectionState) {
  if (!selectionState) return '';
  if (!selectionState.isCollapsed && selectionState.selectedLineCount > 1) {
    return `Ln ${selectionState.startLine}:${selectionState.startColumn}\u2013${selectionState.endLine}:${selectionState.endColumn} (${selectionState.selectedLineCount} lines)`;
  }
  return `Ln ${selectionState.line}, Col ${selectionState.column}`;
}

export function createNodeSelectionState(
  rootBlocks = [],
  blockId,
  rawStart = 0,
  rawEnd = rawStart,
  direction = 'none'
) {
  if (!blockId) return null;
  const location = findAstNodeLocation(rootBlocks, blockId);
  if (!location) return null;

  const bounds = clampSelectionBounds(
    location.node.content || '',
    rawStart,
    rawEnd,
    direction
  );

  return {
    blockId,
    nodeType: location.node.type,
    pathIndices: location.pathIndices,
    pathBlockIds: location.pathBlockIds,
    depth: location.depth,
    flatIndex: location.flatIndex,
    totalNodes: location.totalNodes,
    ...bounds,
  };
}

export function remapOffsetForTextDiff(offset, prevText = '', nextText = '') {
  const prev = String(prevText ?? '');
  const next = String(nextText ?? '');
  const clamped = normalizeOffset(offset, prev.length);
  if (prev === next) return clamped;

  let prefixLen = 0;
  const minLen = Math.min(prev.length, next.length);
  while (prefixLen < minLen && prev[prefixLen] === next[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    prefixLen + suffixLen < minLen &&
    prev[prev.length - 1 - suffixLen] === next[next.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const prevChangedEnd = prev.length - suffixLen;
  const nextChangedEnd = next.length - suffixLen;

  if (clamped <= prefixLen) {
    return clamped;
  }
  if (clamped >= prevChangedEnd) {
    return Math.max(prefixLen, clamped + (next.length - prev.length));
  }
  return Math.max(prefixLen, Math.min(nextChangedEnd, next.length));
}

export function reconcileSelectionAfterAstChange(
  prevSelection,
  nextRootBlocks = [],
  prevRootBlocks = []
) {
  if (!prevSelection?.blockId) return null;
  const nextLoc = findAstNodeLocation(nextRootBlocks, prevSelection.blockId);
  if (!nextLoc) return null;

  let nextStart = prevSelection.start ?? 0;
  let nextEnd = prevSelection.end ?? nextStart;

  if (Array.isArray(prevRootBlocks) && prevRootBlocks.length > 0) {
    const prevLoc = findAstNodeLocation(prevRootBlocks, prevSelection.blockId);
    if (prevLoc && prevLoc.node.content !== nextLoc.node.content) {
      nextStart = remapOffsetForTextDiff(
        nextStart,
        prevLoc.node.content || '',
        nextLoc.node.content || ''
      );
      nextEnd = remapOffsetForTextDiff(
        nextEnd,
        prevLoc.node.content || '',
        nextLoc.node.content || ''
      );
    }
  }

  return createNodeSelectionState(
    nextRootBlocks,
    prevSelection.blockId,
    nextStart,
    nextEnd,
    prevSelection.direction
  );
}

/**
 * Computes the target character offset within `content` when entering the
 * first or last line vertically from an adjacent AST node at `targetColumn`.
 */
export function computeVerticalMoveOffset(
  content = '',
  edge = 'first',
  targetColumn = 1
) {
  const text = String(content ?? '');
  const colNum = Number(targetColumn);
  const safeCol = Number.isFinite(colNum) ? Math.max(1, Math.trunc(colNum)) : 1;
  const lines = text.split('\n');

  if (edge === 'last') {
    const lastLine = lines[lines.length - 1] ?? '';
    const lastLineStart = text.length - lastLine.length;
    return lastLineStart + Math.min(lastLine.length, safeCol - 1);
  }

  const firstLine = lines[0] ?? '';
  return Math.min(firstLine.length, safeCol - 1);
}

/**
 * Classifies keyboard navigation across AST nodes, distinguishing vertical
 * ArrowUp/ArrowDown transitions (which preserve column) from horizontal/boundary jumps.
 */
export function getAstNavigationIntent(
  content = '',
  start = 0,
  end = 0,
  key = '',
  modifiers = {}
) {
  const { ctrlKey = false, metaKey = false, altKey = false, shiftKey = false } = modifiers || {};
  if ((ctrlKey || metaKey) && !altKey && !shiftKey) {
    if (key === 'Home') {
      return { direction: 'first', axis: 'boundary', column: 1 };
    }
    if (key === 'End') {
      return { direction: 'last', axis: 'boundary', column: null };
    }
    return null;
  }

  if (shiftKey || altKey || ctrlKey || metaKey) return null;
  if (start !== end) return null;
  const text = String(content ?? '');
  const offset = normalizeOffset(start, text.length);

  if (key === 'ArrowLeft' && offset === 0) {
    return { direction: 'prev', axis: 'horizontal', column: null };
  }
  if (key === 'ArrowRight' && offset === text.length) {
    return { direction: 'next', axis: 'horizontal', column: null };
  }
  if (key === 'ArrowUp' && !text.slice(0, offset).includes('\n')) {
    return {
      direction: 'prev',
      axis: 'vertical',
      column: computeLineAndColumn(text, offset).column,
    };
  }
  if (key === 'ArrowDown' && !text.slice(offset).includes('\n')) {
    return {
      direction: 'next',
      axis: 'vertical',
      column: computeLineAndColumn(text, offset).column,
    };
  }
  return null;
}

export function shouldMoveAcrossAstNode(
  content = '',
  start = 0,
  end = 0,
  key = '',
  modifiers = {}
) {
  return getAstNavigationIntent(content, start, end, key, modifiers)?.direction ?? null;
}

export function getAdjacentAstNodeTarget(
  rootBlocks = [],
  currentBlockId,
  direction,
  optionsOrIsEditable = defaultIsEditableNode
) {
  if (!currentBlockId || (direction !== 'prev' && direction !== 'next')) {
    return null;
  }

  const isOptionObj =
    optionsOrIsEditable && typeof optionsOrIsEditable === 'object';
  const isEditable =
    typeof optionsOrIsEditable === 'function'
      ? optionsOrIsEditable
      : typeof optionsOrIsEditable?.isEditable === 'function'
        ? optionsOrIsEditable.isEditable
        : defaultIsEditableNode;
  const axis = isOptionObj ? optionsOrIsEditable.axis : 'horizontal';
  const preferredColumn = isOptionObj ? optionsOrIsEditable.preferredColumn : null;

  const editableNodes = flattenAstNodes(rootBlocks).filter((entry) =>
    isEditable(entry.node)
  );
  const currentIndex = editableNodes.findIndex(
    (entry) => entry.node.blockId === currentBlockId
  );
  if (currentIndex === -1) return null;

  const targetIndex = direction === 'prev' ? currentIndex - 1 : currentIndex + 1;
  if (targetIndex < 0 || targetIndex >= editableNodes.length) {
    return null;
  }

  const targetEntry = editableNodes[targetIndex];
  const targetContent = String(targetEntry.node.content ?? '');
  const targetOffset =
    axis === 'vertical' && Number.isFinite(Number(preferredColumn))
      ? computeVerticalMoveOffset(
          targetContent,
          direction === 'prev' ? 'last' : 'first',
          preferredColumn
        )
      : direction === 'prev'
        ? targetContent.length
        : 0;

  return toNodeTarget(targetEntry, targetOffset);
}

/**
 * Returns the first or last editable AST node target for document-boundary shortcuts.
 */
export function getAstBoundaryNodeTarget(
  rootBlocks = [],
  edge = 'first',
  isEditable = defaultIsEditableNode
) {
  if (edge !== 'first' && edge !== 'last') {
    return null;
  }

  const editableNodes = flattenAstNodes(rootBlocks).filter((entry) =>
    isEditable(entry.node)
  );
  if (editableNodes.length === 0) return null;

  const targetEntry =
    edge === 'first' ? editableNodes[0] : editableNodes[editableNodes.length - 1];
  const targetContent = String(targetEntry.node.content ?? '');
  return toNodeTarget(targetEntry, edge === 'first' ? 0 : targetContent.length);
}

/**
 * Resolves a block ID (such as a non-editable list container in the AST outline)
 * to itself if editable, or its first editable descendant.
 */
export function resolveEditableNodeTarget(
  rootBlocks = [],
  targetBlockId,
  isEditable = defaultIsEditableNode
) {
  if (!targetBlockId) return null;
  const flattened = flattenAstNodes(rootBlocks);
  const targetEntry = flattened.find((entry) => entry.node.blockId === targetBlockId);
  if (!targetEntry) return null;

  if (isEditable(targetEntry.node)) {
    return toNodeTarget(targetEntry, 0);
  }

  const descendant = flattened.find(
    (entry) =>
      entry.flatIndex > targetEntry.flatIndex &&
      entry.pathBlockIds.includes(targetBlockId) &&
      isEditable(entry.node)
  );
  return descendant ? toNodeTarget(descendant, 0) : null;
}

/**
 * Picks the nearest surviving editable AST node after deleting `deletedBlockId`
 * (including when deleting a container node that holds the active child).
 */
export function getPostDeleteFocusTarget(
  rootBlocks = [],
  deletedBlockId,
  isEditable = defaultIsEditableNode
) {
  if (!deletedBlockId) return null;
  const flattened = flattenAstNodes(rootBlocks);
  const deletedEntry = flattened.find((entry) => entry.node.blockId === deletedBlockId);
  if (!deletedEntry) return null;

  const remainingEditable = flattened.filter(
    (entry) => !entry.pathBlockIds.includes(deletedBlockId) && isEditable(entry.node)
  );
  if (remainingEditable.length === 0) return null;

  let prevEntry = null;
  for (const entry of remainingEditable) {
    if (entry.flatIndex < deletedEntry.flatIndex) {
      prevEntry = entry;
    } else {
      break;
    }
  }

  if (prevEntry) {
    const prevContent = String(prevEntry.node.content ?? '');
    return toNodeTarget(prevEntry, prevContent.length);
  }

  return toNodeTarget(remainingEditable[0], 0);
}

/**
 * Computes document-wide cursor/selection offsets and ancestor node types
 * across all editable AST nodes in pre-order sequence.
 */
export function computeGlobalSelectionBounds(
  rootBlocks = [],
  selectionState = null,
  isEditable = defaultIsEditableNode
) {
  if (!selectionState?.blockId) return null;

  const flattened = flattenAstNodes(rootBlocks);
  const typeById = new Map(flattened.map((entry) => [entry.node.blockId, entry.node.type]));

  let targetEntry = null;
  let offsetBeforeTarget = 0;
  let totalCharacters = 0;

  for (const entry of flattened) {
    if (entry.node.blockId === selectionState.blockId) {
      targetEntry = entry;
      offsetBeforeTarget = totalCharacters;
    }
    if (isEditable(entry.node)) {
      totalCharacters += String(entry.node.content ?? '').length;
    }
  }

  if (!targetEntry) return null;

  const localLength = isEditable(targetEntry.node)
    ? String(targetEntry.node.content ?? '').length
    : 0;
  const localStart = normalizeOffset(selectionState.start ?? 0, localLength);
  const localEnd = normalizeOffset(selectionState.end ?? localStart, localLength);
  const orderedStart = Math.min(localStart, localEnd);
  const orderedEnd = Math.max(localStart, localEnd);

  return {
    globalStart: offsetBeforeTarget + orderedStart,
    globalEnd: offsetBeforeTarget + orderedEnd,
    totalCharacters,
    ancestorTypes: targetEntry.pathBlockIds
      .map((id) => typeById.get(id))
      .filter(Boolean),
  };
}

/**
 * Resolves the nearest AST block ID from a DOM element via its `[data-block-id]` wrapper.
 */
export function getAstBlockIdFromElement(element) {
  if (!element || typeof element.closest !== 'function') return null;
  const container = element.closest('[data-block-id]');
  if (!container || typeof container.getAttribute !== 'function') return null;
  const blockId = container.getAttribute('data-block-id');
  return typeof blockId === 'string' && blockId.trim() ? blockId : null;
}

/**
 * Classifies a `blur` event on a block wrapper so moving focus to a block's own
 * toolbar controls preserves the lock and selection, child-block blurs are ignored
 * by ancestors, and leaving the block tree clears active cursor state cleanly.
 */
export function classifyAstBlockBlur(currentBlockId, sourceElement, relatedElement) {
  if (!currentBlockId) {
    return { shouldBlur: false, targetBlockId: null, isTargetTextarea: false };
  }

  const sourceBlockId = getAstBlockIdFromElement(sourceElement);
  if (sourceBlockId && sourceBlockId !== currentBlockId) {
    return { shouldBlur: false, targetBlockId: null, isTargetTextarea: false };
  }

  const targetBlockId = getAstBlockIdFromElement(relatedElement);
  if (targetBlockId === currentBlockId) {
    return { shouldBlur: false, targetBlockId, isTargetTextarea: false };
  }

  const tagName =
    typeof relatedElement?.tagName === 'string'
      ? relatedElement.tagName.toUpperCase()
      : '';

  return {
    shouldBlur: true,
    targetBlockId,
    isTargetTextarea: tagName === 'TEXTAREA',
  };
}

/**
 * Resolves keyboard navigation targets (`ArrowDown`, `ArrowUp`, `Home`, `End`)
 * across all AST outline items in pre-order sequence.
 */
export function getAstOutlineNavigationTarget(rootBlocks = [], currentBlockId, key = '') {
  const flattened = flattenAstNodes(rootBlocks);
  if (flattened.length === 0) return null;

  let targetEntry = null;
  if (key === 'Home') {
    targetEntry = flattened[0];
  } else if (key === 'End') {
    targetEntry = flattened[flattened.length - 1];
  } else if (key === 'ArrowDown' || key === 'ArrowUp') {
    const currentIndex = flattened.findIndex(
      (entry) => entry.node.blockId === currentBlockId
    );
    if (currentIndex === -1) return null;
    const nextIndex = key === 'ArrowDown' ? currentIndex + 1 : currentIndex - 1;
    if (nextIndex < 0 || nextIndex >= flattened.length) return null;
    targetEntry = flattened[nextIndex];
  } else {
    return null;
  }

  return {
    blockId: targetEntry.node.blockId,
    nodeType: targetEntry.node.type,
    pathIndices: targetEntry.pathIndices,
    depth: targetEntry.depth,
  };
}

/**
 * Builds an accessible label for an AST outline item including its structural path,
 * block type, text preview, and active cursor or selection bounds.
 */
export function getAstOutlineButtonLabel(node, pathIndices = [], activeSelection = null) {
  const pathLabel = formatAstPathLabel(pathIndices);
  const typeLabel = node?.type || 'block';
  const preview =
    String(node?.content ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'empty';
  let boundsSuffix = '';
  if (activeSelection) {
    if (activeSelection.isCollapsed) {
      boundsSuffix = `, cursor at line ${activeSelection.line} column ${activeSelection.column}`;
    } else if (activeSelection.selectedLineCount > 1) {
      boundsSuffix = `, selected characters ${activeSelection.start} to ${activeSelection.end} across lines ${activeSelection.startLine} to ${activeSelection.endLine}`;
    } else {
      boundsSuffix = `, selected characters ${activeSelection.start} to ${activeSelection.end}`;
    }
  }
  return `Section ${pathLabel}, ${typeLabel}: ${preview}${boundsSuffix}`;
}
