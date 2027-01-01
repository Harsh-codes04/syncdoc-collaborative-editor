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

export const CONVERTIBLE_BLOCK_TYPES = [
  BLOCK_TYPES.PARAGRAPH,
  BLOCK_TYPES.HEADING,
  BLOCK_TYPES.CODE,
  BLOCK_TYPES.CALLOUT,
  BLOCK_TYPES.QUOTE,
];

const HEADING_LEVEL_SET = new Set([1, 2, 3]);
const CONVERTIBLE_TYPE_SET = new Set(CONVERTIBLE_BLOCK_TYPES);

/**
 * Returns the block types a node can safely convert into without violating
 * AST invariants (lists/list-items stay locked, and blocks with children
 * cannot become code blocks).
 */
export function getConvertibleBlockTypes(node) {
  if (!node || typeof node !== 'object') return [];
  if (node.type === BLOCK_TYPES.LIST || node.type === BLOCK_TYPES.LIST_ITEM) {
    return [];
  }
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  return hasChildren
    ? CONVERTIBLE_BLOCK_TYPES.filter((type) => type !== BLOCK_TYPES.CODE)
    : [...CONVERTIBLE_BLOCK_TYPES];
}

export function getDefaultAttributesForType(type, existingAttributes = {}) {
  const safeExisting =
    existingAttributes &&
    typeof existingAttributes === 'object' &&
    !Array.isArray(existingAttributes)
      ? existingAttributes
      : {};

  if (type === BLOCK_TYPES.HEADING) {
    return {
      ...safeExisting,
      level: HEADING_LEVEL_SET.has(safeExisting.level) ? safeExisting.level : 2,
    };
  }
  if (type === BLOCK_TYPES.CODE) {
    const rawLang =
      typeof safeExisting.language === 'string'
        ? safeExisting.language.trim().toLowerCase()
        : '';
    return {
      ...safeExisting,
      language: rawLang || 'javascript',
    };
  }
  return { ...safeExisting };
}

const CONTROL_CHAR_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const UNSAFE_URI_PATTERN =
  /j[\t\r\n]*a[\t\r\n]*v[\t\r\n]*a[\t\r\n]*s[\t\r\n]*c[\t\r\n]*r[\t\r\n]*i[\t\r\n]*p[\t\r\n]*t\s*:|v[\t\r\n]*b[\t\r\n]*s[\t\r\n]*c[\t\r\n]*r[\t\r\n]*i[\t\r\n]*p[\t\r\n]*t\s*:|d[\t\r\n]*a[\t\r\n]*t[\t\r\n]*a\s*:\s*(?:text\/(?:html|javascript|ecmascript|vbscript|xml|xsl)|application\/(?:(?:x-)?(?:javascript|ecmascript)|(?:xhtml\+)?xml)|image\/svg\+xml)(?:;[^\s,]*)?\s*[,:]?/gi;
const ENCODED_OR_TAG_OPEN_PATTERN =
  /<(?:[a-z!/]|[^>]*>)|&(?:lt|gt|amp|colon|tab|newline|quot|apos|#0*\d{1,7}|#x0*[0-9a-f]{1,6});?/i;
const FALLBACK_DANGEROUS_HTML_PATTERN =
  /<\s*(?:script|style)\b[^>]*>[\s\S]*?<\s*\/\s*(?:script|style)\s*>|<\s*\/?\s*(?:script|iframe|object|embed|applet|meta|link|base|svg|img|style|form|template|noscript)\b[^>]*>?|(?:on[a-z]+|srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const FALLBACK_CODE_XSS_PATTERN =
  /<\s*\/?\s*(?:script|style|iframe|object|embed|applet|meta|link|base|form|template|noscript)\b[^>]*>|<\s*(?:svg|math)\b[^>]*\bon[a-z]+\s*=[\s\S]*?<\s*\/\s*(?:svg|math)\s*>|<\s*(?:svg|math)\b[^>]*\bon[a-z]+\s*=[^>]*>|(?:on[a-z]+|srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SENSITIVE_NODE_KEYS = new Set(['accessKey', 'accessKeyHash', 'accessSalt', '__v']);
const SENSITIVE_NODE_KEYS_LOWER = new Set(
  Array.from(SENSITIVE_NODE_KEYS, (key) => key.toLowerCase())
);
const MAX_CLIENT_SANITIZE_PASSES = 8;
const FORBIDDEN_NODE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function decodeNumericEntity(raw, radix) {
  const code = Number.parseInt(raw, radix);
  if (!Number.isFinite(code) || code < 0x09 || code > 0x10ffff) return '';
  if (code >= 0xd800 && code <= 0xdfff) return '';
  return String.fromCodePoint(code);
}

function hasUnsafeUri(text) {
  UNSAFE_URI_PATTERN.lastIndex = 0;
  return UNSAFE_URI_PATTERN.test(text);
}

function stripUnsafeUrisClient(value) {
  let current = value;
  for (let pass = 0; pass < MAX_CLIENT_SANITIZE_PASSES; pass += 1) {
    const stripped = current.replace(UNSAFE_URI_PATTERN, '');
    if (stripped === current) break;
    current = stripped;
  }
  return current;
}

function decodeCommonEntities(text) {
  return text
    .replace(/&#x0*([0-9a-f]{1,6});?/gi, (_m, hex) => decodeNumericEntity(hex, 16))
    .replace(/&#0*(\d{1,7});?/g, (_m, dec) => decodeNumericEntity(dec, 10))
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&colon;/gi, ':')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

export function sanitizeClientText(value) {
  if (value === undefined || value === null) return '';
  let current = String(value).replace(CONTROL_CHAR_PATTERN, '');

  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    const strictPlainConfig = {
      ALLOWED_TAGS: [],
      ALLOWED_ATTR: [],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      KEEP_CONTENT: true,
      RETURN_DOM_FRAGMENT: true,
    };
    for (let pass = 0; pass < MAX_CLIENT_SANITIZE_PASSES; pass += 1) {
      const frag = DOMPurify.sanitize(current, strictPlainConfig);
      const next = (frag.textContent || '').replace(CONTROL_CHAR_PATTERN, '');
      if (next === current || !ENCODED_OR_TAG_OPEN_PATTERN.test(next)) {
        current = next;
        break;
      }
      current = next;
    }
    if (/<(?:[a-z!/]|[^>]*>)/i.test(current)) {
      const finalFrag = DOMPurify.sanitize(current, strictPlainConfig);
      current = (finalFrag.textContent || '').replace(CONTROL_CHAR_PATTERN, '');
    }
    return stripUnsafeUrisClient(current).replace(CONTROL_CHAR_PATTERN, '');
  }

  for (let pass = 0; pass < MAX_CLIENT_SANITIZE_PASSES; pass += 1) {
    const stripped = current.replace(FALLBACK_DANGEROUS_HTML_PATTERN, '');
    const decoded = decodeCommonEntities(stripped).replace(CONTROL_CHAR_PATTERN, '');
    if (decoded === current) {
      current = stripped;
      break;
    }
    if (!ENCODED_OR_TAG_OPEN_PATTERN.test(decoded) && !hasUnsafeUri(decoded)) {
      current = stripped;
      break;
    }
    current = decoded;
  }
  current = current.replace(FALLBACK_DANGEROUS_HTML_PATTERN, '');
  return stripUnsafeUrisClient(current).replace(CONTROL_CHAR_PATTERN, '');
}

export function sanitizeClientCodeText(value) {
  if (value === undefined || value === null) return '';
  let current = String(value).replace(CONTROL_CHAR_PATTERN, '');

  for (let pass = 0; pass < MAX_CLIENT_SANITIZE_PASSES; pass += 1) {
    const strippedTags = current.replace(FALLBACK_CODE_XSS_PATTERN, '');
    const next = stripUnsafeUrisClient(strippedTags).replace(CONTROL_CHAR_PATTERN, '');
    if (next === current) break;
    current = next;
  }

  return current;
}

function isRestrictedNodeKey(key) {
  return (
    key.startsWith('$') ||
    key.includes('.') ||
    SENSITIVE_NODE_KEYS.has(key) ||
    SENSITIVE_NODE_KEYS_LOWER.has(key.toLowerCase()) ||
    FORBIDDEN_NODE_KEYS.has(key)
  );
}

export function sanitizeAstNodesClient(nodes = [], visited = new WeakSet()) {
  if (!Array.isArray(nodes) || visited.has(nodes)) return [];
  visited.add(nodes);

  try {
    return nodes.map((node) => {
      if (!node || typeof node !== 'object') return node;
      if (visited.has(node)) {
        return {
          blockId: '',
          type: BLOCK_TYPES.PARAGRAPH,
          content: '',
          attributes: {},
          parentId: null,
          order: 0,
          children: [],
        };
      }
      visited.add(node);

      try {
        const rawAttrs =
          node.attributes && typeof node.attributes === 'object' && !Array.isArray(node.attributes)
            ? node.attributes
            : {};
        const safeAttrs = {};
        for (const [key, val] of Object.entries(rawAttrs)) {
          if (isRestrictedNodeKey(key)) continue;
          if (typeof val === 'string') {
            safeAttrs[key] = sanitizeClientText(val).trim();
          } else if (typeof val === 'number' && Number.isFinite(val)) {
            safeAttrs[key] = val;
          } else if (typeof val === 'boolean') {
            safeAttrs[key] = val;
          }
        }

        const safeNode = {};
        for (const [key, val] of Object.entries(node)) {
          if (
            key === 'content' ||
            key === 'attributes' ||
            key === 'children' ||
            isRestrictedNodeKey(key)
          ) {
            continue;
          }
          if (key === 'blockId') {
            safeNode.blockId = typeof val === 'string' ? sanitizeClientText(val).trim() : val;
          } else if (key === 'parentId') {
            safeNode.parentId =
              val === null || val === undefined
                ? null
                : typeof val === 'string'
                  ? sanitizeClientText(val).trim()
                  : val;
          } else {
            safeNode[key] = val;
          }
        }

        safeNode.content =
          node.type === BLOCK_TYPES.CODE
            ? sanitizeClientCodeText(node.content)
            : sanitizeClientText(node.content);
        safeNode.attributes = safeAttrs;
        safeNode.children = sanitizeAstNodesClient(node.children || [], visited);

        return safeNode;
      } finally {
        visited.delete(node);
      }
    });
  } finally {
    visited.delete(nodes);
  }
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

/**
 * Reports whether `targetBlockId` can move up or down among its current siblings.
 */
export function getSiblingMoveAvailability(nodes = [], targetBlockId) {
  if (!Array.isArray(nodes) || !targetBlockId) {
    return { canMoveUp: false, canMoveDown: false };
  }

  const index = nodes.findIndex((node) => node.blockId === targetBlockId);
  if (index !== -1) {
    return {
      canMoveUp: index > 0,
      canMoveDown: index < nodes.length - 1,
    };
  }

  for (const node of nodes) {
    if (node.children?.length) {
      const nested = getSiblingMoveAvailability(node.children, targetBlockId);
      if (nested.canMoveUp || nested.canMoveDown) {
        return nested;
      }
      if (findBlockExists(node.children, targetBlockId)) {
        return nested;
      }
    }
  }

  return { canMoveUp: false, canMoveDown: false };
}

function findBlockExists(nodes = [], targetBlockId) {
  for (const node of nodes) {
    if (node.blockId === targetBlockId) return true;
    if (node.children?.length && findBlockExists(node.children, targetBlockId)) {
      return true;
    }
  }
  return false;
}

/**
 * Reorders `targetBlockId` one slot up or down among its siblings while
 * normalizing `order` indices and preserving untouched sibling references.
 */
export function moveBlockInTree(nodes = [], targetBlockId, direction, parentId = null) {
  if (!Array.isArray(nodes) || !targetBlockId) return nodes;
  if (direction !== 'up' && direction !== 'down') return nodes;

  const index = nodes.findIndex((node) => node.blockId === targetBlockId);
  if (index !== -1) {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= nodes.length) {
      return nodes;
    }
    const reordered = [...nodes];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved);
    return normalizeSiblingOrder(reordered, parentId);
  }

  let changed = false;
  const next = nodes.map((node) => {
    if (!node.children?.length || changed) {
      return node;
    }
    const updatedChildren = moveBlockInTree(
      node.children,
      targetBlockId,
      direction,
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

/**
 * Converts a block to `nextType` when allowed by AST invariants, normalizing
 * type-specific default attributes and re-sanitizing content on code/prose transitions.
 */
export function changeBlockTypeInTree(nodes = [], targetBlockId, nextType) {
  if (!Array.isArray(nodes) || !targetBlockId || !CONVERTIBLE_TYPE_SET.has(nextType)) {
    return nodes;
  }

  let changed = false;
  const next = nodes.map((node) => {
    if (node.blockId === targetBlockId) {
      const allowed = getConvertibleBlockTypes(node);
      if (node.type === nextType || !allowed.includes(nextType)) {
        return node;
      }
      changed = true;
      const nextContent =
        nextType === BLOCK_TYPES.CODE
          ? sanitizeClientCodeText(node.content)
          : node.type === BLOCK_TYPES.CODE
            ? sanitizeClientText(node.content)
            : node.content;
      return {
        ...node,
        type: nextType,
        content: nextContent,
        attributes: getDefaultAttributesForType(nextType, node.attributes),
      };
    }

    if (node.children?.length && !changed) {
      const updatedChildren = changeBlockTypeInTree(
        node.children,
        targetBlockId,
        nextType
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
