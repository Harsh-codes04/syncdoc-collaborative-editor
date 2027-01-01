import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  BLOCK_TYPES,
  CONVERTIBLE_BLOCK_TYPES,
  appendChildBlockInTree,
  changeBlockTypeInTree,
  countAstBlocks,
  createBlockNode,
  deleteBlockFromTree,
  getConvertibleBlockTypes,
  getDefaultAttributesForType,
  getSiblingMoveAvailability,
  insertBlockAfterInTree,
  moveBlockInTree,
  reconcileAstWithPrev,
  sanitizeAstNodesClient,
  sanitizeClientCodeText,
  sanitizeClientText,
  updateBlockInTree,
} from '../src/types/ast.js';
import {
  applyBlockPatchToYDoc,
  extractAstFromYDoc,
  insertBlockAfterInYDoc,
  populateYDocFromAst,
} from '../src/types/yjsAstBridge.js';

test('updateBlockInTree preserves sibling references while updating target node', () => {
  const heading = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  const para = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 1);
  const tree = [heading, para];

  const updated = updateBlockInTree(tree, para.blockId, { content: 'Updated text' });

  assert.equal(updated[0], heading);
  assert.notEqual(updated[1], para);
  assert.equal(updated[1].content, 'Updated text');
});

test('insertBlockAfterInTree, appendChildBlockInTree, and deleteBlockFromTree maintain parentId and order', () => {
  const callout = createBlockNode(BLOCK_TYPES.CALLOUT, null, 0);
  const para = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 1);
  let tree = [callout, para];

  const inserted = createBlockNode(BLOCK_TYPES.CODE);
  tree = insertBlockAfterInTree(tree, callout.blockId, inserted);
  assert.equal(tree.length, 3);
  assert.equal(tree[1].blockId, inserted.blockId);
  assert.equal(tree[1].parentId, null);
  assert.equal(tree[1].order, 1);
  assert.equal(tree[2].order, 2);

  const child = createBlockNode(BLOCK_TYPES.PARAGRAPH);
  tree = appendChildBlockInTree(tree, callout.blockId, child);
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].parentId, callout.blockId);
  assert.equal(tree[0].children[0].order, 0);
  assert.equal(countAstBlocks(tree), 4);

  tree = deleteBlockFromTree(tree, inserted.blockId);
  assert.equal(tree.length, 2);
  assert.equal(tree[1].order, 1);
});

test('reconcileAstWithPrev preserves untouched sibling object identity after remote updates', () => {
  const block1 = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  const block2 = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 1);
  const prev = [block1, block2];

  const cloned = structuredClone(prev);
  cloned[1].content = 'Remote CRDT edit';

  const reconciled = reconcileAstWithPrev(prev, cloned);
  assert.equal(reconciled[0], block1);
  assert.notEqual(reconciled[1], block2);
  assert.equal(reconciled[1].content, 'Remote CRDT edit');
});

test('yjsAstBridge merges concurrent block insertions and text patches across Y.Doc peers', () => {
  const b1 = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  b1.content = 'Spec';
  const b2 = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 1);
  b2.content = 'Initial body';

  const docA = new Y.Doc();
  const docB = new Y.Doc();
  populateYDocFromAst(docA, 'CRDT Spec', [b1, b2], 'init');
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA), 'remote');

  const b3 = createBlockNode(BLOCK_TYPES.CODE);
  b3.content = 'console.log("B");';

  applyBlockPatchToYDoc(docA, b2.blockId, { content: 'Initial body updated by A' }, 'local');
  insertBlockAfterInYDoc(docB, b2.blockId, b3, 'local');

  const updateA = Y.encodeStateAsUpdate(docA);
  const updateB = Y.encodeStateAsUpdate(docB);
  Y.applyUpdate(docA, updateB, 'remote');
  Y.applyUpdate(docB, updateA, 'remote');

  const astA = extractAstFromYDoc(docA);
  const astB = extractAstFromYDoc(docB);
  assert.deepEqual(astA, astB);
  assert.equal(astA.rootBlocks.length, 3);
  assert.equal(astA.rootBlocks[1].content, 'Initial body updated by A');
  assert.equal(astA.rootBlocks[2].blockId, b3.blockId);

  docA.destroy();
  docB.destroy();
});

test('client XSS sanitizers strip dangerous tags, entity-decoded scripts, unsafe URIs, and sensitive keys', () => {
  assert.equal(
    sanitizeClientText('<script>alert(1)</script><img src=x onerror=alert(1)>Hello &lt;script&gt;x()&lt;/script&gt;World\u0000'),
    'Hello World'
  );
  assert.equal(
    sanitizeClientText('data:text/html,<script>evil()</script>Clean note'),
    'Clean note'
  );
  assert.equal(
    sanitizeClientCodeText('const x: Array<number> = []; <svg onload=alert(1)></svg>'),
    'const x: Array<number> = []; '
  );

  const sanitized = sanitizeAstNodesClient([
    {
      blockId: 'b1',
      type: BLOCK_TYPES.PARAGRAPH,
      content: '<b>Safe</b><script>xss()</script>',
      attributes: {
        $where: 'bad',
        accessKeyHash: 'secret',
        accessSalt: 'salt',
        note: 'javascript:alert(1)ok',
      },
      parentId: null,
      order: 0,
      children: [],
    },
  ]);

  assert.equal(sanitized[0].content, '<b>Safe</b>');
  assert.equal(sanitized[0].attributes.$where, undefined);
  assert.equal(sanitized[0].attributes.accessKeyHash, undefined);
  assert.equal(sanitized[0].attributes.accessSalt, undefined);
  assert.equal(sanitized[0].attributes.note, 'alert(1)ok');

  assert.equal(sanitizeClientText('&lt;img src=x onerror=alert(1)'), '');
  assert.equal(
    sanitizeClientText('&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;Safe'),
    'Safe'
  );
  assert.equal(
    sanitizeClientText('java\u200Bscript:alert(1) data:text/javascript,bad() ok'),
    'alert(1) bad() ok'
  );
  assert.equal(
    sanitizeClientText('&amp;#x6a;avascript:alert(1)safe'),
    'alert(1)safe'
  );
  assert.equal(
    sanitizeClientText('&amp;#60img src=x onerror=alert(1)'),
    ''
  );
  assert.equal(
    sanitizeClientText('java\tscript:alert(1) vb\nscript:evil() data:text/xml,x ok'),
    'alert(1) evil() x ok'
  );

  const protoPayload = JSON.parse(
    '[{"blockId":"b2","type":"paragraph","content":"Clean","attributes":{"__proto__":{"x":1},"constructor":"bad","a.b":"dot","accessKey":"secret","AccessKeyHash":"leak"},"parentId":null,"order":0,"children":[]}]'
  );
  const cleanedProto = sanitizeAstNodesClient(protoPayload);
  assert.deepEqual(cleanedProto[0].attributes, {});

  // Multi-layer encoded XSS, &Tab; URI smuggling, nested URI chains, and style/template tags
  assert.equal(
    sanitizeClientText(
      '&amp;amp;amp;lt;script&amp;amp;amp;gt;alert(1)&amp;amp;amp;lt;/script&amp;amp;amp;gt;Safe Spec'
    ),
    'Safe Spec'
  );
  assert.equal(
    sanitizeClientText(
      'java&amp;Tab;script:alert(1) data:text/html,java<script></script>script:evil() ok'
    ),
    'alert(1) evil() ok'
  );
  assert.equal(
    sanitizeClientCodeText(
      '<style>body{}</style><template><script>x()</script></template>const items: Array<string> = [];'
    ),
    'body{}x()const items: Array<string> = [];'
  );
  assert.equal(
    sanitizeClientText(
      'data:text/ecmascript,evil() data:application/ecmascript,x() data:text/vbscript,msg() data:text/xsl,y() d\ta\tt\ta:text/html,<script>z()</script>ok'
    ),
    'evil() x() msg() y() ok'
  );
});

test('sanitizeClientCodeText blocks nested tag reconstruction and sanitizeAstNodesClient scrubs node-level secrets and cycles', () => {
  assert.equal(
    sanitizeClientCodeText('<scr<script>ipt>alert(1)</script>const ok: Array<string> = [];'),
    'alert(1)const ok: Array<string> = [];'
  );
  assert.equal(
    sanitizeClientCodeText('<scrjavascript:ipt>steal()</script><ifra<iframe>me src=x></iframe>'),
    'steal()'
  );

  const rawNode = JSON.parse(
    '{"blockId":"<script>x()</script>b-safe","type":"paragraph","content":"Clean","attributes":{"ok":true},"accessKey":"raw-secret","accessKeyHash":"hash","accessSalt":"salt","__v":3,"$where":"1==1","__proto__":{"admin":true},"parentId":null,"order":0,"children":[]}'
  );
  const [sanitizedNode] = sanitizeAstNodesClient([rawNode]);
  assert.equal(sanitizedNode.blockId, 'b-safe');
  assert.equal(sanitizedNode.accessKey, undefined);
  assert.equal(sanitizedNode.accessKeyHash, undefined);
  assert.equal(sanitizedNode.accessSalt, undefined);
  assert.equal(sanitizedNode.__v, undefined);
  assert.equal(sanitizedNode.$where, undefined);
  assert.equal({}.admin, undefined);

  const cyclicNode = {
    blockId: 'cyclic-1',
    type: BLOCK_TYPES.CALLOUT,
    content: '<script>evil()</script>Root',
    attributes: {},
    parentId: null,
    order: 0,
    children: [],
  };
  cyclicNode.children.push(cyclicNode);

  const [sanitizedCycle] = sanitizeAstNodesClient([cyclicNode]);
  assert.equal(sanitizedCycle.content, 'Root');
  assert.equal(sanitizedCycle.children[0].blockId, '');
  assert.deepEqual(sanitizedCycle.children[0].children, []);
});

test('moveBlockInTree and getSiblingMoveAvailability reorder root and nested siblings safely', () => {
  const h1 = createBlockNode(BLOCK_TYPES.HEADING, null, 0);
  const callout = createBlockNode(BLOCK_TYPES.CALLOUT, null, 1);
  const childA = createBlockNode(BLOCK_TYPES.PARAGRAPH, callout.blockId, 0);
  const childB = createBlockNode(BLOCK_TYPES.QUOTE, callout.blockId, 1);
  callout.children = [childA, childB];
  const tail = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 2);

  let tree = [h1, callout, tail];
  assert.deepEqual(getSiblingMoveAvailability(tree, h1.blockId), {
    canMoveUp: false,
    canMoveDown: true,
  });
  assert.deepEqual(getSiblingMoveAvailability(tree, tail.blockId), {
    canMoveUp: true,
    canMoveDown: false,
  });
  assert.deepEqual(getSiblingMoveAvailability(tree, childA.blockId), {
    canMoveUp: false,
    canMoveDown: true,
  });
  assert.deepEqual(getSiblingMoveAvailability(tree, childB.blockId), {
    canMoveUp: true,
    canMoveDown: false,
  });
  assert.deepEqual(getSiblingMoveAvailability(tree, 'missing-id'), {
    canMoveUp: false,
    canMoveDown: false,
  });

  // Boundary no-ops and invalid directions return the original tree reference.
  assert.equal(moveBlockInTree(tree, h1.blockId, 'up'), tree);
  assert.equal(moveBlockInTree(tree, tail.blockId, 'down'), tree);
  assert.equal(moveBlockInTree(tree, h1.blockId, 'sideways'), tree);

  // Move callout up above h1 while keeping untouched tail identity.
  tree = moveBlockInTree(tree, callout.blockId, 'up');
  assert.equal(tree[0].blockId, callout.blockId);
  assert.equal(tree[0].order, 0);
  assert.equal(tree[1].blockId, h1.blockId);
  assert.equal(tree[1].order, 1);
  assert.equal(tree[2], tail);
  assert.equal(tree[2].order, 2);

  // Reorder nested children inside callout while preserving h1 and tail references.
  const prevH1 = tree[1];
  tree = moveBlockInTree(tree, childB.blockId, 'up');
  assert.equal(tree[1], prevH1);
  assert.equal(tree[2], tail);
  assert.equal(tree[0].children[0].blockId, childB.blockId);
  assert.equal(tree[0].children[0].order, 0);
  assert.equal(tree[0].children[0].parentId, callout.blockId);
  assert.equal(tree[0].children[1].blockId, childA.blockId);
  assert.equal(tree[0].children[1].order, 1);

  tree = moveBlockInTree(tree, childB.blockId, 'down');
  assert.equal(tree[0].children[0].blockId, childA.blockId);
  assert.equal(tree[0].children[1].blockId, childB.blockId);
});

test('getConvertibleBlockTypes and changeBlockTypeInTree enforce AST invariants and normalize attributes', () => {
  const leafPara = createBlockNode(BLOCK_TYPES.PARAGRAPH, null, 0);
  leafPara.content = 'Safe note <script>alert(1)</script>';
  const parentCallout = createBlockNode(BLOCK_TYPES.CALLOUT, null, 1);
  const childPara = createBlockNode(BLOCK_TYPES.PARAGRAPH, parentCallout.blockId, 0);
  childPara.content = 'Nested child';
  parentCallout.children = [childPara];
  const list = createBlockNode(BLOCK_TYPES.LIST, null, 2);
  const item = createBlockNode(BLOCK_TYPES.LIST_ITEM, list.blockId, 0);
  list.children = [item];

  assert.deepEqual(getConvertibleBlockTypes(leafPara), CONVERTIBLE_BLOCK_TYPES);
  assert.equal(getConvertibleBlockTypes(parentCallout).includes(BLOCK_TYPES.CODE), false);
  assert.deepEqual(getConvertibleBlockTypes(list), []);
  assert.deepEqual(getConvertibleBlockTypes(item), []);
  assert.deepEqual(getConvertibleBlockTypes(null), []);

  assert.deepEqual(getDefaultAttributesForType(BLOCK_TYPES.HEADING, { level: 9 }), {
    level: 2,
  });
  assert.deepEqual(getDefaultAttributesForType(BLOCK_TYPES.CODE, { language: '  ' }), {
    language: 'javascript',
  });

  let tree = [leafPara, parentCallout, list];
  // Illegal conversions return original tree reference.
  assert.equal(changeBlockTypeInTree(tree, list.blockId, BLOCK_TYPES.PARAGRAPH), tree);
  assert.equal(changeBlockTypeInTree(tree, item.blockId, BLOCK_TYPES.QUOTE), tree);
  assert.equal(changeBlockTypeInTree(tree, parentCallout.blockId, BLOCK_TYPES.CODE), tree);
  assert.equal(changeBlockTypeInTree(tree, leafPara.blockId, 'unknown'), tree);
  assert.equal(changeBlockTypeInTree(tree, leafPara.blockId, BLOCK_TYPES.PARAGRAPH), tree);

  // Convert leaf paragraph to heading (default level 2) then to code (default language javascript).
  tree = changeBlockTypeInTree(tree, leafPara.blockId, BLOCK_TYPES.HEADING);
  assert.equal(tree[0].type, BLOCK_TYPES.HEADING);
  assert.equal(tree[0].attributes.level, 2);
  assert.equal(tree[1], parentCallout);

  tree = changeBlockTypeInTree(tree, leafPara.blockId, BLOCK_TYPES.CODE);
  assert.equal(tree[0].type, BLOCK_TYPES.CODE);
  assert.equal(tree[0].attributes.language, 'javascript');
  assert.equal(tree[0].content.includes('<script>'), false);

  // Convert container with children to quote, preserving nested children and parentId.
  tree = changeBlockTypeInTree(tree, parentCallout.blockId, BLOCK_TYPES.QUOTE);
  assert.equal(tree[1].type, BLOCK_TYPES.QUOTE);
  assert.equal(tree[1].children.length, 1);
  assert.equal(tree[1].children[0].parentId, parentCallout.blockId);
});
