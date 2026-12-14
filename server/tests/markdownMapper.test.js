import test from 'node:test';
import assert from 'node:assert/strict';
import { astToMarkdown, markdownToAst } from '../src/utils/markdownAstMapper.js';
import { validateAndNormalizeAst } from '../src/utils/astValidator.js';

test('markdownToAst maps headings, code, callouts, quotes, lists, and strips XSS', () => {
  const md = [
    '# SyncDoc Spec <script>alert(1)</script>',
    '',
    'Intro paragraph with **bold** text.',
    '',
    '```typescript',
    'const items: Array<string> = ["ok"];',
    '```',
    '',
    '> [!NOTE] Architecture invariant',
    '> Children inside callout remain validated.',
    '',
    '> Quoted rationale',
    '',
    '- First requirement',
    '- Second requirement',
  ].join('\n');

  const ast = markdownToAst(md);
  validateAndNormalizeAst(ast);

  assert.equal(ast.length, 6);
  assert.equal(ast[0].type, 'heading');
  assert.equal(ast[0].attributes.level, 1);
  assert.equal(ast[0].content, 'SyncDoc Spec');

  assert.equal(ast[1].type, 'paragraph');
  assert.equal(ast[2].type, 'code');
  assert.equal(ast[2].attributes.language, 'typescript');
  assert.equal(ast[2].content, 'const items: Array<string> = ["ok"];');

  assert.equal(ast[3].type, 'callout');
  assert.equal(ast[3].children.length, 1);
  assert.equal(ast[3].children[0].parentId, ast[3].blockId);

  assert.equal(ast[4].type, 'quote');
  assert.equal(ast[5].type, 'list');
  assert.equal(ast[5].children.length, 2);
  assert.equal(ast[5].children[0].type, 'list-item');

  const roundTrip = astToMarkdown(ast);
  assert.match(roundTrip, /^# SyncDoc Spec/m);
  assert.match(roundTrip, /```typescript/);
  assert.match(roundTrip, /> \[!NOTE\] Architecture invariant/);
  assert.match(roundTrip, /- First requirement/);
});
