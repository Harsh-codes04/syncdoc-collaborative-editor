import * as Y from 'yjs';
import { validate as isValidUuid } from 'uuid';
import { BLOCK_TYPES, HEADING_LEVELS } from '../utils/astValidator.js';
import { sanitizeCodeText, sanitizePlainText } from '../utils/sanitizer.js';

const VALID_BLOCK_TYPES = new Set(BLOCK_TYPES);

const FORBIDDEN_ATTR_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  'accessKey',
  'accessKeyHash',
  'accessSalt',
  '__v',
]);
const FORBIDDEN_ATTR_KEYS_LOWER = new Set(
  Array.from(FORBIDDEN_ATTR_KEYS, (key) => key.toLowerCase())
);

export function applyTextDiff(yText, nextValue) {
  const prevValue = yText.toString();
  if (prevValue === nextValue) return;

  let prefixLen = 0;
  const minLen = Math.min(prevValue.length, nextValue.length);
  while (prefixLen < minLen && prevValue[prefixLen] === nextValue[prefixLen]) {
    prefixLen += 1;
  }

  let prevSuffix = prevValue.length;
  let nextSuffix = nextValue.length;
  while (
    prevSuffix > prefixLen &&
    nextSuffix > prefixLen &&
    prevValue[prevSuffix - 1] === nextValue[nextSuffix - 1]
  ) {
    prevSuffix -= 1;
    nextSuffix -= 1;
  }

  const deleteCount = prevSuffix - prefixLen;
  const insertText = nextValue.slice(prefixLen, nextSuffix);

  if (deleteCount > 0) {
    yText.delete(prefixLen, deleteCount);
  }
  if (insertText.length > 0) {
    yText.insert(prefixLen, insertText);
  }
}

function createYBlockNode(node, parentId) {
  const yNode = new Y.Map();
  yNode.set('blockId', node.blockId);
  yNode.set('type', node.type);
  yNode.set('parentId', parentId ?? null);

  const yContent = new Y.Text();
  if (node.content) {
    yContent.insert(0, node.content);
  }
  yNode.set('content', yContent);

  const yAttrs = new Y.Map();
  if (node.attributes && typeof node.attributes === 'object') {
    for (const [key, val] of Object.entries(node.attributes)) {
      yAttrs.set(key, val);
    }
  }
  yNode.set('attributes', yAttrs);

  const yChildren = new Y.Array();
  const childIds = (node.children || []).map((child) => child.blockId);
  if (childIds.length > 0) {
    yChildren.insert(0, childIds);
  }
  yNode.set('children', yChildren);

  return yNode;
}

export function populateYDocFromAst(ydoc, title, rootBlocks = [], origin = 'init') {
  const yMeta = ydoc.getMap('meta');
  const yRootIds = ydoc.getArray('rootIds');
  const yNodes = ydoc.getMap('nodes');

  ydoc.transact(() => {
    yMeta.set('title', title || 'Untitled Technical Spec');
    if (yRootIds.length > 0) {
      yRootIds.delete(0, yRootIds.length);
    }
    for (const key of Array.from(yNodes.keys())) {
      yNodes.delete(key);
    }

    function insertTree(nodes, parentId, targetArray) {
      const ids = [];
      for (const node of nodes) {
        const yNode = createYBlockNode(node, parentId);
        yNodes.set(node.blockId, yNode);
        ids.push(node.blockId);

        if (Array.isArray(node.children) && node.children.length > 0) {
          insertTree(node.children, node.blockId, yNode.get('children'));
        }
      }
      if (ids.length > 0 && targetArray === yRootIds) {
        yRootIds.insert(0, ids);
      }
    }

    insertTree(rootBlocks, null, yRootIds);
  }, origin);
}

export function extractAstFromYDoc(ydoc) {
  const yMeta = ydoc.getMap('meta');
  const yRootIds = ydoc.getArray('rootIds');
  const yNodes = ydoc.getMap('nodes');
  const visited = new Set();

  function buildList(ids, expectedParentId) {
    const result = [];
    for (const blockId of ids) {
      if (visited.has(blockId)) continue;
      const yNode = yNodes.get(blockId);
      if (!yNode) continue;

      visited.add(blockId);
      const yContent = yNode.get('content');
      const yAttrs = yNode.get('attributes');
      const yChildren = yNode.get('children');

      const childIds = yChildren ? yChildren.toArray() : [];
      const children = buildList(childIds, blockId);

      result.push({
        blockId,
        type: yNode.get('type') || 'paragraph',
        content: yContent ? yContent.toString() : '',
        attributes: yAttrs ? yAttrs.toJSON() : {},
        parentId: expectedParentId,
        order: result.length,
        children,
      });
    }
    return result;
  }

  return {
    title: yMeta.get('title') || 'Untitled Technical Spec',
    rootBlocks: buildList(yRootIds.toArray(), null),
  };
}

/**
 * Sanitizes Y.Doc title, block text, attributes, and AST structural invariants
 * in-place so raw CRDT updates cannot propagate XSS payloads, NoSQL operators,
 * sensitive keys, or malformed tree structures that break persistence.
 */
export function sanitizeYDocAst(ydoc, origin = 'server-sanitize') {
  if (!ydoc) return false;

  const yMeta = ydoc.getMap('meta');
  const yRootIds = ydoc.getArray('rootIds');
  const yNodes = ydoc.getMap('nodes');
  const pendingOps = [];
  const repairedTypes = new Map();
  const visitedIds = new Set();

  for (const metaKey of Array.from(yMeta.keys())) {
    if (metaKey !== 'title') {
      pendingOps.push(() => yMeta.delete(metaKey));
    }
  }

  const rawTitle = yMeta.get('title');
  if (typeof rawTitle === 'string') {
    const cleanTitle = sanitizePlainText(rawTitle);
    if (cleanTitle !== rawTitle) {
      pendingOps.push(() => yMeta.set('title', cleanTitle));
    }
  } else if (rawTitle !== undefined) {
    pendingOps.push(() => yMeta.set('title', 'Untitled Technical Spec'));
  }

  function sanitizeIdArray(yIds, expectedParentId, parentType) {
    if (!yIds || typeof yIds.toArray !== 'function') return;

    if (parentType === 'code') {
      if (yIds.length > 0) {
        pendingOps.push(() => yIds.delete(0, yIds.length));
      }
      return;
    }

    const rawIds = yIds.toArray();
    const indicesToRemove = [];

    rawIds.forEach((childId, idx) => {
      if (typeof childId !== 'string' || !isValidUuid(childId) || visitedIds.has(childId)) {
        indicesToRemove.push(idx);
        return;
      }

      const yChild = yNodes.get(childId);
      if (!yChild || typeof yChild.get !== 'function') {
        indicesToRemove.push(idx);
        return;
      }

      visitedIds.add(childId);
      const rawType = yChild.get('type');
      let safeType = VALID_BLOCK_TYPES.has(rawType) ? rawType : 'paragraph';
      if (parentType === 'list') {
        safeType = 'list-item';
      } else if (safeType === 'list-item') {
        safeType = 'paragraph';
      }

      repairedTypes.set(childId, safeType);
      if (rawType !== safeType) {
        pendingOps.push(() => yChild.set('type', safeType));
      }

      if (yChild.get('blockId') !== childId) {
        pendingOps.push(() => yChild.set('blockId', childId));
      }

      if ((yChild.get('parentId') ?? null) !== expectedParentId) {
        pendingOps.push(() => yChild.set('parentId', expectedParentId));
      }

      const yAttrs = yChild.get('attributes');
      if (safeType === 'heading' && yAttrs && typeof yAttrs.get === 'function') {
        const rawLevel = yAttrs.get('level');
        if (rawLevel !== undefined && !HEADING_LEVELS.has(rawLevel)) {
          pendingOps.push(() => yAttrs.set('level', 1));
        }
      }

      const yChildren = yChild.get('children');
      if (yChildren && typeof yChildren.toArray === 'function') {
        sanitizeIdArray(yChildren, childId, safeType);
      }
    });

    if (indicesToRemove.length > 0) {
      pendingOps.push(() => {
        for (let i = indicesToRemove.length - 1; i >= 0; i -= 1) {
          yIds.delete(indicesToRemove[i], 1);
        }
      });
    }
  }

  sanitizeIdArray(yRootIds, null, null);

  for (const [mapKey, yNode] of yNodes.entries()) {
    if (!yNode || typeof yNode.get !== 'function') continue;

    const rawNodeType = yNode.get('type');
    const nodeType = repairedTypes.has(mapKey)
      ? repairedTypes.get(mapKey)
      : VALID_BLOCK_TYPES.has(rawNodeType)
        ? rawNodeType
        : 'paragraph';
    if (!repairedTypes.has(mapKey) && rawNodeType !== nodeType) {
      pendingOps.push(() => yNode.set('type', nodeType));
    }

    const yContent = yNode.get('content');
    if (yContent && typeof yContent.toString === 'function') {
      const rawContent = yContent.toString();
      const safeContent =
        nodeType === 'code'
          ? sanitizeCodeText(rawContent)
          : sanitizePlainText(rawContent);
      if (safeContent !== rawContent) {
        pendingOps.push(() => applyTextDiff(yContent, safeContent));
      }
    }

    const yAttrs = yNode.get('attributes');
    if (yAttrs && typeof yAttrs.entries === 'function') {
      for (const [key, val] of Array.from(yAttrs.entries())) {
        if (
          typeof key !== 'string' ||
          !key ||
          key.startsWith('$') ||
          key.includes('.') ||
          FORBIDDEN_ATTR_KEYS.has(key) ||
          FORBIDDEN_ATTR_KEYS_LOWER.has(key.toLowerCase())
        ) {
          pendingOps.push(() => yAttrs.delete(key));
          continue;
        }

        if (typeof val === 'string') {
          const safeVal = sanitizePlainText(val).trim();
          if (safeVal !== val) {
            pendingOps.push(() => yAttrs.set(key, safeVal));
          }
        } else if (typeof val === 'number') {
          if (!Number.isFinite(val)) {
            pendingOps.push(() => yAttrs.delete(key));
          }
        } else if (typeof val !== 'boolean') {
          pendingOps.push(() => yAttrs.delete(key));
        }
      }
    }
  }

  if (pendingOps.length === 0) {
    return false;
  }

  ydoc.transact(() => {
    for (const applyOp of pendingOps) {
      applyOp();
    }
  }, origin);

  return true;
}
