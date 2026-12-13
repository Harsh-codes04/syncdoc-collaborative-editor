import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import {
  AstValidationError,
  countBlocks,
  validateAndNormalizeAst,
} from '../src/utils/astValidator.js';

test('validates nested AST and normalizes sequential order indices', () => {
  const rootId = uuidv4();
  const quoteId = uuidv4();
  const listId = uuidv4();
  const item1Id = uuidv4();
  const item2Id = uuidv4();

  const ast = [
    {
      blockId: rootId,
      type: 'callout',
      content: 'Note',
      parentId: null,
      order: 10,
      children: [
        {
          blockId: quoteId,
          type: 'quote',
          content: 'Nested quote',
          parentId: rootId,
          order: 42,
          children: [],
        },
      ],
    },
    {
      blockId: listId,
      type: 'list',
      content: '',
      parentId: null,
      order: 99,
      children: [
        {
          blockId: item1Id,
          type: 'list-item',
          content: 'First',
          parentId: listId,
          order: 5,
          children: [],
        },
        {
          blockId: item2Id,
          type: 'list-item',
          content: 'Second',
          parentId: listId,
          order: 8,
          children: [],
        },
      ],
    },
  ];

  validateAndNormalizeAst(ast);

  assert.equal(ast[0].order, 0);
  assert.equal(ast[0].children[0].order, 0);
  assert.equal(ast[1].order, 1);
  assert.equal(ast[1].children[0].order, 0);
  assert.equal(ast[1].children[1].order, 1);
  assert.equal(countBlocks(ast), 5);
});

test('rejects mismatched parentId on root and nested blocks', () => {
  const idA = uuidv4();
  const idB = uuidv4();

  assert.throws(
    () =>
      validateAndNormalizeAst([
        { blockId: idA, type: 'paragraph', content: 'x', parentId: idB, children: [] },
      ]),
    AstValidationError
  );

  assert.throws(
    () =>
      validateAndNormalizeAst([
        {
          blockId: idA,
          type: 'callout',
          content: 'outer',
          parentId: null,
          children: [
            { blockId: idB, type: 'paragraph', content: 'bad parent', parentId: null, children: [] },
          ],
        },
      ]),
    AstValidationError
  );
});

test('rejects circular references (both object cycle and repeated ancestor blockId)', () => {
  const idA = uuidv4();
  const idB = uuidv4();

  const cyclicObj = {
    blockId: idA,
    type: 'callout',
    content: 'cycle',
    parentId: null,
    children: [],
  };
  cyclicObj.children.push(cyclicObj);

  assert.throws(() => validateAndNormalizeAst([cyclicObj]), /Circular/);

  assert.throws(
    () =>
      validateAndNormalizeAst([
        {
          blockId: idA,
          type: 'callout',
          content: 'outer',
          parentId: null,
          children: [
            {
              blockId: idB,
              type: 'quote',
              content: 'mid',
              parentId: idA,
              children: [
                {
                  blockId: idA,
                  type: 'paragraph',
                  content: 'cycle back to A',
                  parentId: idB,
                  children: [],
                },
              ],
            },
          ],
        },
      ]),
    /Circular reference/
  );
});

test('rejects duplicate sibling blockIds', () => {
  const dupId = uuidv4();
  assert.throws(
    () =>
      validateAndNormalizeAst([
        { blockId: dupId, type: 'paragraph', content: '1', parentId: null, children: [] },
        { blockId: dupId, type: 'paragraph', content: '2', parentId: null, children: [] },
      ]),
    /Duplicate blockId/
  );
});

test('enforces structural rules for code, list, list-item, and heading', () => {
  const idA = uuidv4();
  const idB = uuidv4();

  assert.throws(
    () =>
      validateAndNormalizeAst([
        {
          blockId: idA,
          type: 'code',
          content: 'const x = 1;',
          parentId: null,
          children: [
            { blockId: idB, type: 'paragraph', content: 'illegal', parentId: idA, children: [] },
          ],
        },
      ]),
    /Code block/
  );

  assert.throws(
    () =>
      validateAndNormalizeAst([
        {
          blockId: idA,
          type: 'list',
          content: '',
          parentId: null,
          children: [
            { blockId: idB, type: 'paragraph', content: 'not list-item', parentId: idA, children: [] },
          ],
        },
      ]),
    /list-item/
  );

  assert.throws(
    () =>
      validateAndNormalizeAst([
        { blockId: idA, type: 'list-item', content: 'orphan', parentId: null, children: [] },
      ]),
    /parent block of type "list"/
  );

  assert.throws(
    () =>
      validateAndNormalizeAst([
        {
          blockId: idA,
          type: 'heading',
          content: 'bad level',
          attributes: { level: 5 },
          parentId: null,
          children: [],
        },
      ]),
    /level must be 1, 2, or 3/
  );
});
