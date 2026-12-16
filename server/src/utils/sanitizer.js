import crypto from 'node:crypto';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { stripDangerousKeys } from '../middleware/security.js';

const { window } = new JSDOM('');
const DOMPurify = createDOMPurify(window);

const UNSAFE_URI_PATTERN = /\b(?:javascript|vbscript|data:text\/html):/gi;
const DANGEROUS_CODE_XSS_PATTERN =
  /<\s*\/?\s*(?:script|iframe|object|embed|applet|meta|link|base)\b[^>]*>|on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

export function sanitizePlainText(value) {
  if (value === undefined || value === null) return '';
  const text = String(value);
  const fragment = DOMPurify.sanitize(text, {
    ALLOWED_TAGS: [],
    ALLOWED_ATTR: [],
    RETURN_DOM_FRAGMENT: true,
  });
  return (fragment.textContent || '').replace(UNSAFE_URI_PATTERN, '');
}

export function sanitizeCodeText(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(DANGEROUS_CODE_XSS_PATTERN, '')
    .replace(UNSAFE_URI_PATTERN, '');
}

export function sanitizeAttributes(attributes) {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
    return {};
  }
  const safeKeysObj = stripDangerousKeys(attributes);
  const cleaned = {};
  for (const [key, val] of Object.entries(safeKeysObj)) {
    if (typeof val === 'string') {
      cleaned[key] = sanitizePlainText(val).trim();
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      cleaned[key] = val;
    }
  }
  return cleaned;
}

export function sanitizeAstBlocks(blocks = []) {
  if (!Array.isArray(blocks)) return;

  for (const node of blocks) {
    if (!node || typeof node !== 'object') continue;

    node.content =
      node.type === 'code'
        ? sanitizeCodeText(node.content)
        : sanitizePlainText(node.content);

    node.attributes = sanitizeAttributes(node.attributes);

    if (Array.isArray(node.children) && node.children.length > 0) {
      sanitizeAstBlocks(node.children);
    }
  }
}

const MAX_SELECTION_OFFSET = 100_000;
const VALID_SELECTION_DIRECTIONS = new Set(['forward', 'backward', 'none']);

export function sanitizeSelectionBounds(rawSelection) {
  if (!rawSelection || typeof rawSelection !== 'object' || Array.isArray(rawSelection)) {
    return null;
  }

  const blockId = sanitizePlainText(rawSelection.blockId).trim().slice(0, 64);
  if (!blockId) {
    return null;
  }

  const clampBound = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(MAX_SELECTION_OFFSET, Math.trunc(num)));
  };

  const clampPosInt = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 1) return 1;
    return Math.min(MAX_SELECTION_OFFSET, Math.trunc(num));
  };

  const a = clampBound(rawSelection.start);
  const b = clampBound(rawSelection.end ?? a);
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  const direction = VALID_SELECTION_DIRECTIONS.has(rawSelection.direction)
    ? rawSelection.direction
    : 'none';

  return {
    blockId,
    start,
    end,
    direction,
    line: clampPosInt(rawSelection.line),
    column: clampPosInt(rawSelection.column),
  };
}

export function hashAccessKey(rawKey) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(rawKey, salt, 32).toString('hex');
  return { salt, hash };
}

export function verifyAccessKey(rawKey, salt, storedHash) {
  if (
    typeof rawKey !== 'string' ||
    !rawKey ||
    typeof salt !== 'string' ||
    !salt ||
    typeof storedHash !== 'string' ||
    !storedHash
  ) {
    return false;
  }

  try {
    const derived = crypto.scryptSync(rawKey, salt, 32);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
