import * as Y from 'yjs';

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
