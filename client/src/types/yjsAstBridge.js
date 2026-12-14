import * as Y from 'yjs';
import { BLOCK_TYPES } from './ast.js';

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

    function insertTree(nodes, parentId, isRoot) {
      const ids = [];
      for (const node of nodes) {
        const yNode = createYBlockNode(node, parentId);
        yNodes.set(node.blockId, yNode);
        ids.push(node.blockId);

        if (Array.isArray(node.children) && node.children.length > 0) {
          insertTree(node.children, node.blockId, false);
        }
      }
      if (isRoot && ids.length > 0) {
        yRootIds.insert(0, ids);
      }
    }

    insertTree(rootBlocks, null, true);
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
        type: yNode.get('type') || BLOCK_TYPES.PARAGRAPH,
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

export function applyTitleEditToYDoc(ydoc, nextTitle, origin = 'local') {
  ydoc.transact(() => {
    ydoc.getMap('meta').set('title', nextTitle);
  }, origin);
}

export function applyBlockPatchToYDoc(ydoc, blockId, patch, origin = 'local') {
  const yNode = ydoc.getMap('nodes').get(blockId);
  if (!yNode) return false;

  ydoc.transact(() => {
    if (patch.content !== undefined) {
      const yContent = yNode.get('content');
      if (yContent) {
        applyTextDiff(yContent, patch.content);
      }
    }
    if (patch.attributes && typeof patch.attributes === 'object') {
      const yAttrs = yNode.get('attributes');
      if (yAttrs) {
        for (const [key, val] of Object.entries(patch.attributes)) {
          yAttrs.set(key, val);
        }
      }
    }
  }, origin);

  return true;
}

export function insertBlockAfterInYDoc(ydoc, afterBlockId, newBlock, origin = 'local') {
  const yRootIds = ydoc.getArray('rootIds');
  const yNodes = ydoc.getMap('nodes');

  function findParentArray(ids, parentId) {
    const idx = ids.indexOf(afterBlockId);
    if (idx !== -1) {
      return {
        targetArray: parentId === null ? yRootIds : yNodes.get(parentId)?.get('children'),
        insertIndex: idx + 1,
        parentId,
      };
    }

    for (const id of ids) {
      const childIds = yNodes.get(id)?.get('children')?.toArray() || [];
      if (childIds.length > 0) {
        const found = findParentArray(childIds, id);
        if (found) return found;
      }
    }
    return null;
  }

  const location = findParentArray(yRootIds.toArray(), null);
  if (!location || !location.targetArray) return false;

  ydoc.transact(() => {
    const yNode = createYBlockNode(newBlock, location.parentId);
    yNodes.set(newBlock.blockId, yNode);
    location.targetArray.insert(location.insertIndex, [newBlock.blockId]);
  }, origin);

  return true;
}

export function appendChildBlockInYDoc(ydoc, parentBlockId, newBlock, origin = 'local') {
  const yNodes = ydoc.getMap('nodes');
  const yParent = yNodes.get(parentBlockId);
  if (!yParent) return false;

  const yChildren = yParent.get('children');
  if (!yChildren) return false;

  const childType =
    yParent.get('type') === BLOCK_TYPES.LIST ? BLOCK_TYPES.LIST_ITEM : newBlock.type;

  ydoc.transact(() => {
    const yNode = createYBlockNode({ ...newBlock, type: childType }, parentBlockId);
    yNodes.set(newBlock.blockId, yNode);
    yChildren.push([newBlock.blockId]);
  }, origin);

  return true;
}

export function appendRootBlockInYDoc(ydoc, newBlock, origin = 'local') {
  const yRootIds = ydoc.getArray('rootIds');
  const yNodes = ydoc.getMap('nodes');

  ydoc.transact(() => {
    const yNode = createYBlockNode(newBlock, null);
    yNodes.set(newBlock.blockId, yNode);
    yRootIds.push([newBlock.blockId]);
  }, origin);
}

export function deleteBlockFromYDoc(ydoc, targetBlockId, origin = 'local') {
  const yRootIds = ydoc.getArray('rootIds');
  const yNodes = ydoc.getMap('nodes');

  function removeFromList(yArr) {
    const arr = yArr.toArray();
    const idx = arr.indexOf(targetBlockId);
    if (idx !== -1) {
      yArr.delete(idx, 1);
      return true;
    }
    for (const id of arr) {
      const childArr = yNodes.get(id)?.get('children');
      if (childArr && removeFromList(childArr)) {
        return true;
      }
    }
    return false;
  }

  function deleteSubtree(blockId) {
    const yNode = yNodes.get(blockId);
    if (!yNode) return;
    const childIds = yNode.get('children')?.toArray() || [];
    for (const cid of childIds) {
      deleteSubtree(cid);
    }
    yNodes.delete(blockId);
  }

  ydoc.transact(() => {
    if (removeFromList(yRootIds)) {
      deleteSubtree(targetBlockId);
    }
  }, origin);
}
