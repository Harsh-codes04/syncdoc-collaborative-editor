import crypto from 'node:crypto';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { stripDangerousKeys } from '../middleware/security.js';

const { window } = new JSDOM('');
const DOMPurify = createDOMPurify(window);

const CONTROL_CHAR_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const UNSAFE_URI_PATTERN =
  /\bj[\t\r\n]*a[\t\r\n]*v[\t\r\n]*a[\t\r\n]*s[\t\r\n]*c[\t\r\n]*r[\t\r\n]*i[\t\r\n]*p[\t\r\n]*t\s*:|\bv[\t\r\n]*b[\t\r\n]*s[\t\r\n]*c[\t\r\n]*r[\t\r\n]*i[\t\r\n]*p[\t\r\n]*t\s*:|\bdata\s*:\s*(?:text\/(?:html|javascript|xml)|application\/(?:x-)?javascript|application\/(?:xhtml\+)?xml|image\/svg\+xml)(?:;[^\s,]*)?\s*[,:]?/gi;
const ENCODED_OR_TAG_OPEN_PATTERN =
  /<(?:[a-z!/]|[^>]*>)|&(?:lt|gt|amp|colon|#0*\d{1,7}|#x0*[0-9a-f]{1,6});?/i;
const DANGEROUS_CODE_XSS_PATTERN =
  /<\s*\/?\s*(?:script|iframe|object|embed|applet|meta|link|base)\b[^>]*>|<\s*(?:svg|math)\b[^>]*\bon[a-z]+\s*=[\s\S]*?<\s*\/\s*(?:svg|math)\s*>|<\s*(?:svg|math)\b[^>]*\bon[a-z]+\s*=[^>]*>|(?:on[a-z]+|srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SENSITIVE_DOCUMENT_KEYS = new Set([
  'accessKey',
  'accessKeyHash',
  'accessSalt',
  '__v',
]);
const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const STRICT_PLAIN_CONFIG = {
  ALLOWED_TAGS: [],
  ALLOWED_ATTR: [],
  RETURN_DOM_FRAGMENT: true,
};

/**
 * Strips HTML/XSS payloads via strict DOMPurify passes, including entity-encoded
 * and unclosed tags (e.g. `&lt;script&gt;`, `&lt;img src=x onerror=alert(1)`)
 * while keeping ordinary comparison prose intact.
 */
export function sanitizePlainText(value) {
  if (value === undefined || value === null) return '';
  let current = String(value).replace(CONTROL_CHAR_PATTERN, '');

  for (let pass = 0; pass < 4; pass += 1) {
    const fragment = DOMPurify.sanitize(current, STRICT_PLAIN_CONFIG);
    const next = (fragment.textContent || '').replace(CONTROL_CHAR_PATTERN, '');
    if (next === current || !ENCODED_OR_TAG_OPEN_PATTERN.test(next)) {
      current = next;
      break;
    }
    current = next;
  }

  return current.replace(UNSAFE_URI_PATTERN, '').replace(CONTROL_CHAR_PATTERN, '');
}

export function sanitizeCodeText(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(CONTROL_CHAR_PATTERN, '')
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
    if (SENSITIVE_DOCUMENT_KEYS.has(key)) continue;
    const safeKey = sanitizePlainText(key).trim().slice(0, 64);
    if (!safeKey) continue;

    if (typeof val === 'string') {
      cleaned[safeKey] = sanitizePlainText(val).trim();
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      cleaned[safeKey] = val;
    } else if (typeof val === 'boolean') {
      cleaned[safeKey] = val;
    }
  }
  return cleaned;
}

/**
 * Recursively strips private credential fields from plain objects/arrays before
 * serialization or external emission, guarding against circular references.
 */
export function redactSensitiveFields(value, activeAncestors = new WeakSet()) {
  if (Array.isArray(value)) {
    if (activeAncestors.has(value)) return undefined;
    activeAncestors.add(value);
    try {
      return value.map((item) => redactSensitiveFields(item, activeAncestors));
    } finally {
      activeAncestors.delete(value);
    }
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (activeAncestors.has(value)) {
    return undefined;
  }

  activeAncestors.add(value);
  try {
    const cleaned = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_DOCUMENT_KEYS.has(key) || FORBIDDEN_OBJECT_KEYS.has(key)) {
        continue;
      }
      const redacted = redactSensitiveFields(entry, activeAncestors);
      if (redacted !== undefined) {
        cleaned[key] = redacted;
      }
    }
    return cleaned;
  } finally {
    activeAncestors.delete(value);
  }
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
