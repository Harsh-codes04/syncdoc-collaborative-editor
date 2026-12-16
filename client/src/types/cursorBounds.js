import { BLOCK_TYPES } from './ast.js';

export const VALID_SELECTION_DIRECTIONS = new Set(['forward', 'backward', 'none']);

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

  return {
    start,
    end,
    direction: normalizedDirection,
    caretOffset,
    isCollapsed: start === end,
    selectionLength: end - start,
    line,
    column,
    contentLength: maxLen,
  };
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

export function shouldMoveAcrossAstNode(content = '', start = 0, end = 0, key = '') {
  if (start !== end) return null;
  const text = String(content ?? '');
  const offset = normalizeOffset(start, text.length);

  if (key === 'ArrowLeft' && offset === 0) {
    return 'prev';
  }
  if (key === 'ArrowRight' && offset === text.length) {
    return 'next';
  }
  if (key === 'ArrowUp' && !text.slice(0, offset).includes('\n')) {
    return 'prev';
  }
  if (key === 'ArrowDown' && !text.slice(offset).includes('\n')) {
    return 'next';
  }
  return null;
}

export function getAdjacentAstNodeTarget(
  rootBlocks = [],
  currentBlockId,
  direction,
  isEditable = (node) => node.type !== BLOCK_TYPES.LIST
) {
  if (!currentBlockId || (direction !== 'prev' && direction !== 'next')) {
    return null;
  }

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
  return {
    blockId: targetEntry.node.blockId,
    offset: direction === 'prev' ? targetContent.length : 0,
    pathIndices: targetEntry.pathIndices,
    depth: targetEntry.depth,
  };
}
