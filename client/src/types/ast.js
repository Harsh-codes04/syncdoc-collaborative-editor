import DOMPurify from 'dompurify';

export const BLOCK_TYPES = {
  HEADING: 'heading',
  PARAGRAPH: 'paragraph',
  CODE: 'code',
  QUOTE: 'quote',
  LIST: 'list',
  LIST_ITEM: 'list-item',
  CALLOUT: 'callout',
};

export const CONTAINER_TYPES = new Set([
  BLOCK_TYPES.CALLOUT,
  BLOCK_TYPES.QUOTE,
  BLOCK_TYPES.LIST,
  BLOCK_TYPES.LIST_ITEM,
]);

export const QUICK_ADD_OPTIONS = [
  { type: BLOCK_TYPES.PARAGRAPH, label: 'Paragraph' },
  { type: BLOCK_TYPES.HEADING, label: 'Heading' },
  { type: BLOCK_TYPES.CODE, label: 'Code Block' },
  { type: BLOCK_TYPES.CALLOUT, label: 'Callout' },
  { type: BLOCK_TYPES.QUOTE, label: 'Quote' },
];

export const CODE_LANGUAGES = [
  'javascript',
  'typescript',
  'python',
  'json',
  'bash',
  'sql',
  'html',
  'css',
  'markdown',
];

export function sanitizeClientText(value) {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (typeof window === 'undefined' || typeof DOMPurify?.sanitize !== 'function') {
    return text.replace(/<\s*\/?\s*script\b[^>]*>/gi, '');
  }
  const frag = DOMPurify.sanitize(text, {
    ALLOWED_TAGS: [],
    ALLOWED_ATTR: [],
    RETURN_DOM_FRAGMENT: true,
  });
  return frag.textContent || '';
}

function generateBlockId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = (Math.random() * 16) | 0;
    const value = char === 'x' ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function createBlockNode(type, parentId = null, order = 0) {
  const defaultAttributes =
    type === BLOCK_TYPES.HEADING
      ? { level: 2 }
      : type === BLOCK_TYPES.CODE
        ? { language: 'javascript' }
        : {};

  return {
    blockId: generateBlockId(),
    type,
    content: '',
    attributes: defaultAttributes,
    parentId,
    order,
    children: [],
  };
}

function normalizeSiblingOrder(nodes, parentId) {
  return nodes.map((node, index) =>
    node.order === index && (node.parentId ?? null) === parentId
      ? node
      : { ...node, parentId, order: index }
  );
}

/**
 * Updates a single block node while preserving exact object identity for all
 * unaffected sibling branches so memoized BlockRenderers do not re-render.
 */
export function updateBlockInTree(nodes, targetBlockId, patch) {
  let changed = false;
  const next = nodes.map((node) => {
    if (node.blockId === targetBlockId) {
      changed = true;
      return {
        ...node,
        ...patch,
        attributes:
          patch.attributes !== undefined
            ? { ...(node.attributes || {}), ...patch.attributes }
            : node.attributes,
      };
    }

    if (node.children?.length) {
      const updatedChildren = updateBlockInTree(node.children, targetBlockId, patch);
      if (updatedChildren !== node.children) {
        changed = true;
        return { ...node, children: updatedChildren };
      }
    }

    return node;
  });

  return changed ? next : nodes;
}

export function insertBlockAfterInTree(nodes, afterBlockId, newBlock, parentId = null) {
  const index = nodes.findIndex((node) => node.blockId === afterBlockId);
  if (index !== -1) {
    const insertedNode = {
      ...newBlock,
      parentId,
      order: index + 1,
    };
    const inserted = [
      ...nodes.slice(0, index + 1),
      insertedNode,
      ...nodes.slice(index + 1),
    ];
    return normalizeSiblingOrder(inserted, parentId);
  }

  let changed = false;
  const next = nodes.map((node) => {
    if (!node.children?.length || changed) {
      return node;
    }
    const updatedChildren = insertBlockAfterInTree(
      node.children,
      afterBlockId,
      newBlock,
      node.blockId
    );
    if (updatedChildren !== node.children) {
      changed = true;
      return { ...node, children: updatedChildren };
    }
    return node;
  });

  return changed ? next : nodes;
}

export function appendChildBlockInTree(nodes, parentBlockId, newBlock) {
  let changed = false;

  const next = nodes.map((node) => {
    if (node.blockId === parentBlockId) {
      const existingChildren = node.children || [];
      const childType =
        node.type === BLOCK_TYPES.LIST ? BLOCK_TYPES.LIST_ITEM : newBlock.type;
      const newChild = {
        ...newBlock,
        type: childType,
        parentId: node.blockId,
        order: existingChildren.length,
      };
      changed = true;
      return {
        ...node,
        children: normalizeSiblingOrder([...existingChildren, newChild], node.blockId),
      };
    }

    if (node.children?.length && !changed) {
      const updatedChildren = appendChildBlockInTree(
        node.children,
        parentBlockId,
        newBlock
      );
      if (updatedChildren !== node.children) {
        changed = true;
        return { ...node, children: updatedChildren };
      }
    }

    return node;
  });

  return changed ? next : nodes;
}

export function deleteBlockFromTree(nodes, targetBlockId, parentId = null) {
  const filtered = nodes.filter((node) => node.blockId !== targetBlockId);
  if (filtered.length !== nodes.length) {
    return normalizeSiblingOrder(filtered, parentId);
  }

  let changed = false;
  const next = nodes.map((node) => {
    if (!node.children?.length) {
      return node;
    }
    const nextChildren = deleteBlockFromTree(node.children, targetBlockId, node.blockId);
    if (nextChildren !== node.children) {
      changed = true;
      return { ...node, children: nextChildren };
    }
    return node;
  });

  return changed ? next : nodes;
}

function shallowEqualObject(a = {}, b = {}) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}

/**
 * Reconciles incoming CRDT-extracted AST trees with the previous React state so
 * untouched sibling blocks keep identical references and avoid re-rendering.
 */
export function reconcileAstWithPrev(prevNodes = [], nextNodes = []) {
  const prevById = new Map(prevNodes.map((node) => [node.blockId, node]));
  let anyChanged = prevNodes.length !== nextNodes.length;

  const reconciled = nextNodes.map((nextNode, index) => {
    const prevNode = prevById.get(nextNode.blockId);
    if (!prevNode) {
      anyChanged = true;
      return nextNode;
    }

    const nextChildren = reconcileAstWithPrev(
      prevNode.children || [],
      nextNode.children || []
    );

    const sameFields =
      prevNode.type === nextNode.type &&
      prevNode.content === nextNode.content &&
      (prevNode.parentId ?? null) === (nextNode.parentId ?? null) &&
      prevNode.order === nextNode.order &&
      shallowEqualObject(prevNode.attributes, nextNode.attributes) &&
      nextChildren === (prevNode.children || []);

    if (sameFields) {
      if (prevNodes[index] !== prevNode) anyChanged = true;
      return prevNode;
    }

    anyChanged = true;
    return {
      ...nextNode,
      children: nextChildren,
    };
  });

  return anyChanged ? reconciled : prevNodes;
}

export function countAstBlocks(nodes = []) {
  let total = 0;
  for (const node of nodes) {
    total += 1;
    if (node.children?.length) {
      total += countAstBlocks(node.children);
    }
  }
  return total;
}
