import { v4 as uuidv4 } from 'uuid';
import { validateAndNormalizeAst } from './astValidator.js';
import { sanitizeAstBlocks } from './sanitizer.js';

function createNode(type, content = '', attributes = {}, parentId = null, order = 0, children = []) {
  return {
    blockId: uuidv4(),
    type,
    content,
    attributes,
    parentId,
    order,
    children,
  };
}

function trimSanitizedBlocks(blocks = []) {
  for (const node of blocks) {
    if (node.type !== 'code' && typeof node.content === 'string') {
      node.content = node.content.trim();
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      trimSanitizedBlocks(node.children);
    }
  }
}

export function markdownToAst(markdown = '') {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const rootBlocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const language = fenceMatch[1] || 'javascript';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      rootBlocks.push(
        createNode('code', codeLines.join('\n'), { language }, null, rootBlocks.length)
      );
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      rootBlocks.push(
        createNode(
          'heading',
          headingMatch[2].trim(),
          { level: headingMatch[1].length },
          null,
          rootBlocks.length
        )
      );
      i += 1;
      continue;
    }

    if (/^>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING)\]/i.test(trimmed)) {
      const calloutId = uuidv4();
      const firstBody = trimmed.replace(/^>\s*\[![A-Z]+\]\s*/i, '').trim();
      const bodyLines = firstBody ? [firstBody] : [];
      i += 1;
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        const sub = lines[i].trim().replace(/^>\s?/, '');
        if (sub) bodyLines.push(sub);
        i += 1;
      }
      const headerText = bodyLines[0] || 'Note';
      const nestedChildren = bodyLines
        .slice(1)
        .map((text, idx) => createNode('paragraph', text, {}, calloutId, idx));
      rootBlocks.push({
        blockId: calloutId,
        type: 'callout',
        content: headerText,
        attributes: {},
        parentId: null,
        order: rootBlocks.length,
        children: nestedChildren,
      });
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      rootBlocks.push(
        createNode('quote', quoteLines.join('\n').trim(), {}, null, rootBlocks.length)
      );
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const listId = uuidv4();
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^[-*]\s+/, '').trim();
        items.push(createNode('list-item', itemText, {}, listId, items.length));
        i += 1;
      }
      rootBlocks.push({
        blockId: listId,
        type: 'list',
        content: '',
        attributes: {},
        parentId: null,
        order: rootBlocks.length,
        children: items,
      });
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s+|```|>\s?|[-*]\s+)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    rootBlocks.push(
      createNode('paragraph', paraLines.join(' '), {}, null, rootBlocks.length)
    );
  }

  sanitizeAstBlocks(rootBlocks);
  trimSanitizedBlocks(rootBlocks);
  validateAndNormalizeAst(rootBlocks);
  return rootBlocks;
}

export function astToMarkdown(blocks = [], depth = 0) {
  const sections = [];

  for (const node of blocks) {
    if (!node) continue;

    if (node.type === 'heading') {
      const level = [1, 2, 3].includes(node.attributes?.level) ? node.attributes.level : 1;
      sections.push(`${'#'.repeat(level)} ${node.content || ''}`.trimEnd());
    } else if (node.type === 'code') {
      const lang = node.attributes?.language || '';
      sections.push(`\`\`\`${lang}\n${node.content || ''}\n\`\`\``);
    } else if (node.type === 'callout') {
      const lines = [`> [!NOTE] ${node.content || ''}`.trimEnd()];
      if (node.children?.length) {
        const childMd = astToMarkdown(node.children, depth + 1)
          .split('\n')
          .map((line) => `> ${line}`);
        lines.push(...childMd);
      }
      sections.push(lines.join('\n'));
    } else if (node.type === 'quote') {
      const lines = (node.content || '')
        .split('\n')
        .map((line) => `> ${line}`);
      if (node.children?.length) {
        const childMd = astToMarkdown(node.children, depth + 1)
          .split('\n')
          .map((line) => `> ${line}`);
        lines.push(...childMd);
      }
      sections.push(lines.join('\n'));
    } else if (node.type === 'list') {
      const items = (node.children || []).map((item) => `- ${item.content || ''}`);
      sections.push(items.join('\n'));
    } else if (node.type === 'list-item') {
      sections.push(`- ${node.content || ''}`);
    } else {
      sections.push(node.content || '');
    }
  }

  return sections.filter(Boolean).join('\n\n');
}
