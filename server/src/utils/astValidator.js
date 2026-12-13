import { validate as isValidUuid } from 'uuid';

export const BLOCK_TYPES = [
  'heading',
  'paragraph',
  'code',
  'quote',
  'list',
  'list-item',
  'callout',
];

export const HEADING_LEVELS = new Set([1, 2, 3]);

export class AstValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AstValidationError';
    this.statusCode = 400;
  }
}

export function validateAndNormalizeAst(rootBlocks) {
  if (!Array.isArray(rootBlocks)) {
    throw new AstValidationError('rootBlocks must be an array');
  }

  const activePathIds = new Set();
  const activePathRefs = new WeakSet();
  const seenIds = new Set();

  function traverse(nodes, expectedParentId, parentType) {
    if (!Array.isArray(nodes)) {
      throw new AstValidationError('Block children must be an array');
    }

    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (!node || typeof node !== 'object') {
        throw new AstValidationError(`Block at index ${index} must be an object`);
      }

      if (activePathRefs.has(node)) {
        throw new AstValidationError('Circular object reference detected in AST');
      }

      if (typeof node.blockId !== 'string' || !isValidUuid(node.blockId)) {
        throw new AstValidationError(
          `Block at index ${index} must have a valid UUID blockId`
        );
      }

      if (activePathIds.has(node.blockId)) {
        throw new AstValidationError(
          `Circular reference detected at blockId "${node.blockId}"`
        );
      }

      if (seenIds.has(node.blockId)) {
        throw new AstValidationError(
          `Duplicate blockId "${node.blockId}" detected in document AST`
        );
      }

      if (!BLOCK_TYPES.includes(node.type)) {
        throw new AstValidationError(
          `Invalid block type "${node.type}" on block "${node.blockId}"`
        );
      }

      const normalizedParentId = node.parentId ?? null;
      if (normalizedParentId !== expectedParentId) {
        throw new AstValidationError(
          `Invalid parentId on block "${node.blockId}": expected ${
            expectedParentId === null ? 'null' : `"${expectedParentId}"`
          }, got ${normalizedParentId === null ? 'null' : `"${normalizedParentId}"`}`
        );
      }

      node.parentId = expectedParentId;
      node.order = index;

      const children = node.children ?? [];
      if (!Array.isArray(children)) {
        throw new AstValidationError(
          `Children of block "${node.blockId}" must be an array`
        );
      }

      if (node.type === 'code' && children.length > 0) {
        throw new AstValidationError(
          `Code block "${node.blockId}" cannot contain nested children`
        );
      }

      if (node.type === 'list') {
        for (const child of children) {
          if (!child || child.type !== 'list-item') {
            throw new AstValidationError(
              `List block "${node.blockId}" can only contain "list-item" children`
            );
          }
        }
      }

      if (node.type === 'list-item' && parentType !== 'list') {
        throw new AstValidationError(
          `List-item block "${node.blockId}" must have a parent block of type "list"`
        );
      }

      if (node.type === 'heading' && node.attributes?.level !== undefined) {
        if (!HEADING_LEVELS.has(node.attributes.level)) {
          throw new AstValidationError(
            `Heading block "${node.blockId}" level must be 1, 2, or 3`
          );
        }
      }

      activePathRefs.add(node);
      activePathIds.add(node.blockId);
      seenIds.add(node.blockId);

      try {
        traverse(children, node.blockId, node.type);
      } finally {
        activePathIds.delete(node.blockId);
        activePathRefs.delete(node);
      }
    }
  }

  traverse(rootBlocks, null, null);
}

export function countBlocks(blocks = []) {
  let total = 0;
  for (const block of blocks) {
    total += 1;
    if (Array.isArray(block.children) && block.children.length > 0) {
      total += countBlocks(block.children);
    }
  }
  return total;
}
