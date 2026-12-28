import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { BLOCK_TYPES, createBlockNode } from '../src/types/ast.js';
import {
  appendChildBlockInYDoc,
  appendRootBlockInYDoc,
  applyBlockPatchToYDoc,
  applyTextDiff,
  applyTitleEditToYDoc,
  deleteBlockFromYDoc,
  extractAstFromYDoc,
  insertBlockAfterInYDoc,
  populateYDocFromAst,
} from '../src/types/yjsAstBridge.js';
import {
  finalizeDisplayName,
  MAX_DISPLAY_NAME_LENGTH,
  sanitizeDisplayNameDraft,
} from '../src/hooks/useCollaborativeDoc.js';

test('applyTextDiff performs minimal prefix/suffix edits and handles edge cases', () => {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('sample');

  yText.insert(0, 'Hello world');
  applyTextDiff(yText, 'Hello SyncDoc world');
  assert.equal(yText.toString(), 'Hello SyncDoc world');

  applyTextDiff(yText, 'Hello SyncDoc world');
  assert.equal(yText.toString(), 'Hello SyncDoc world');

  applyTextDiff(yText, '');
  assert.equal(yText.toString(), '');

  applyTextDiff(yText, 'Fresh');
  assert.equal(yText.toString(), 'Fresh');
  ydoc.destroy();
});

test('yjsAstBridge supports title edits, patches, root/child insertions, and recursive subtree deletion', () => {
  const ydoc = new Y.Doc();
  const h1 = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  h1.content = 'Overview';

  populateYDocFromAst(ydoc, 'Initial Spec', [h1], 'init');
  applyTitleEditToYDoc(ydoc, 'Updated Spec', 'local');

  // Patching existing block updates text and attributes; missing block returns false.
  assert.equal(
    applyBlockPatchToYDoc(ydoc, h1.blockId, {
      content: 'System Overview',
      attributes: { level: 1 },
    }),
    true
  );
  assert.equal(applyBlockPatchToYDoc(ydoc, 'missing-id', { content: 'noop' }), false);

  // Append root callout and nest a paragraph inside it.
  const callout = createBlockNode(BLOCK_TYPES.CALLOUT);
  callout.content = 'Note';
  appendRootBlockInYDoc(ydoc, callout);

  const nestedPara = createBlockNode(BLOCK_TYPES.PARAGRAPH);
  nestedPara.content = 'Child detail';
  assert.equal(appendChildBlockInYDoc(ydoc, callout.blockId, nestedPara), true);
  assert.equal(appendChildBlockInYDoc(ydoc, 'missing-parent', nestedPara), false);

  // Appending a child to a list enforces BLOCK_TYPES.LIST_ITEM.
  const list = createBlockNode(BLOCK_TYPES.LIST);
  assert.equal(insertBlockAfterInYDoc(ydoc, h1.blockId, list), true);
  assert.equal(insertBlockAfterInYDoc(ydoc, 'missing-sibling', list), false);

  const coercedItem = createBlockNode(BLOCK_TYPES.PARAGRAPH);
  coercedItem.content = 'Enforced list item';
  assert.equal(appendChildBlockInYDoc(ydoc, list.blockId, coercedItem), true);

  // Insert sibling after a nested child.
  const secondNested = createBlockNode(BLOCK_TYPES.PARAGRAPH);
  secondNested.content = 'Second child';
  assert.equal(insertBlockAfterInYDoc(ydoc, nestedPara.blockId, secondNested), true);

  const extracted = extractAstFromYDoc(ydoc);
  assert.equal(extracted.title, 'Updated Spec');
  assert.equal(extracted.rootBlocks.length, 3);
  assert.equal(extracted.rootBlocks[0].content, 'System Overview');
  assert.equal(extracted.rootBlocks[0].attributes.level, 1);
  assert.equal(extracted.rootBlocks[1].type, BLOCK_TYPES.LIST);
  assert.equal(extracted.rootBlocks[1].children[0].type, BLOCK_TYPES.LIST_ITEM);
  assert.equal(extracted.rootBlocks[2].children.length, 2);
  assert.equal(extracted.rootBlocks[2].children[1].blockId, secondNested.blockId);

  // Deleting callout recursively removes both callout and its nested children from yNodes.
  deleteBlockFromYDoc(ydoc, callout.blockId);
  const afterDelete = extractAstFromYDoc(ydoc);
  assert.equal(afterDelete.rootBlocks.length, 2);
  const yNodes = ydoc.getMap('nodes');
  assert.equal(yNodes.has(callout.blockId), false);
  assert.equal(yNodes.has(nestedPara.blockId), false);
  assert.equal(yNodes.has(secondNested.blockId), false);

  ydoc.destroy();
});

test('collaborator display-name helpers preserve spaces during typing, strip XSS, and recover blank drafts', () => {
  // Multi-word draft preserves trailing/internal spaces and strips XSS/control characters.
  assert.equal(sanitizeDisplayNameDraft('Ada '), 'Ada ');
  assert.equal(sanitizeDisplayNameDraft('Ada <script>alert(1)</script>Lovelace'), 'Ada Lovelace');
  assert.equal(sanitizeDisplayNameDraft(''), '');
  assert.equal(
    sanitizeDisplayNameDraft('A'.repeat(MAX_DISPLAY_NAME_LENGTH + 15)).length,
    MAX_DISPLAY_NAME_LENGTH
  );

  // Committing trims whitespace and restores fallback when blank.
  assert.equal(finalizeDisplayName('  Grace Hopper  ', 'Engineer-1234'), 'Grace Hopper');
  assert.equal(finalizeDisplayName('   ', 'Engineer-1234'), 'Engineer-1234');
  assert.equal(finalizeDisplayName('<script>x()</script>', '   '), 'Engineer');
});
