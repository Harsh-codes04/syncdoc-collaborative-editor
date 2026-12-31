import crypto from 'node:crypto';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { stripDangerousKeys } from '../middleware/security.js';

const { window } = new JSDOM('');
const DOMPurify = createDOMPurify(window);

const CONTROL_CHAR_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const UNSAFE_URI_PATTERN =
  /j[\t\r\n]*a[\t\r\n]*v[\t\r\n]*a[\t\r\n]*s[\t\r\n]*c[\t\r\n]*r[\t\r\n]*i[\t\r\n]*p[\t\r\n]*t\s*:|v[\t\r\n]*b[\t\r\n]*s[\t\r\n]*c[\t\r\n]*r[\t\r\n]*i[\t\r\n]*p[\t\r\n]*t\s*:|d[\t\r\n]*a[\t\r\n]*t[\t\r\n]*a\s*:\s*(?:text\/(?:html|javascript|ecmascript|vbscript|xml|xsl)|application\/(?:(?:x-)?(?:javascript|ecmascript)|(?:xhtml\+)?xml)|image\/svg\+xml)(?:;[^\s,]*)?\s*[,:]?/gi;
const ENCODED_OR_TAG_OPEN_PATTERN =
  /<(?:[a-z!/]|[^>]*>)|&(?:lt|gt|amp|colon|tab|newline|quot|apos|#0*\d{1,7}|#x0*[0-9a-f]{1,6});?/i;
const DANGEROUS_CODE_XSS_PATTERN =
  /<\s*\/?\s*(?:script|style|iframe|object|embed|applet|meta|link|base|form|template|noscript)\b[^>]*>|<\s*(?:svg|math)\b[^>]*\bon[a-z]+\s*=[\s\S]*?<\s*\/\s*(?:svg|math)\s*>|<\s*(?:svg|math)\b[^>]*\bon[a-z]+\s*=[^>]*>|(?:on[a-z]+|srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SENSITIVE_DOCUMENT_KEYS = new Set([
  'accessKey',
  'accessKeyHash',
  'accessSalt',
  '__v',
]);
const SENSITIVE_DOCUMENT_KEYS_LOWER = new Set(
  Array.from(SENSITIVE_DOCUMENT_KEYS, (key) => key.toLowerCase())
);
const MAX_SANITIZE_PASSES = 8;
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
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  KEEP_CONTENT: true,
  RETURN_DOM_FRAGMENT: true,
};

function stripUnsafeUris(value) {
  let current = value;
  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const stripped = current.replace(UNSAFE_URI_PATTERN, '');
    if (stripped === current) break;
    current = stripped;
  }
  return current;
}

function isSensitiveDocumentKey(key) {
  return (
    SENSITIVE_DOCUMENT_KEYS.has(key) ||
    SENSITIVE_DOCUMENT_KEYS_LOWER.has(String(key).toLowerCase())
  );
}

/**
 * Strips HTML/XSS payloads via strict DOMPurify passes, including multi-encoded
 * and unclosed tags (e.g. `&lt;script&gt;`, `&lt;img src=x onerror=alert(1)`)
 * while keeping ordinary comparison prose intact.
 */
export function sanitizePlainText(value) {
  if (value === undefined || value === null) return '';
  let current = String(value).replace(CONTROL_CHAR_PATTERN, '');

  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const fragment = DOMPurify.sanitize(current, STRICT_PLAIN_CONFIG);
    const next = (fragment.textContent || '').replace(CONTROL_CHAR_PATTERN, '');
    if (next === current || !ENCODED_OR_TAG_OPEN_PATTERN.test(next)) {
      current = next;
      break;
    }
    current = next;
  }

  if (/<(?:[a-z!/]|[^>]*>)/i.test(current)) {
    const finalFragment = DOMPurify.sanitize(current, STRICT_PLAIN_CONFIG);
    current = (finalFragment.textContent || '').replace(CONTROL_CHAR_PATTERN, '');
  }

  return stripUnsafeUris(current).replace(CONTROL_CHAR_PATTERN, '');
}

export function sanitizeCodeText(value) {
  if (value === undefined || value === null) return '';
  let current = String(value).replace(CONTROL_CHAR_PATTERN, '');

  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const strippedTags = current.replace(DANGEROUS_CODE_XSS_PATTERN, '');
    const next = stripUnsafeUris(strippedTags).replace(CONTROL_CHAR_PATTERN, '');
    if (next === current) break;
    current = next;
  }

  return current;
}

export function sanitizeAttributes(attributes) {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
    return {};
  }
  const safeKeysObj = stripDangerousKeys(attributes);
  const cleaned = {};
  for (const [key, val] of Object.entries(safeKeysObj)) {
    if (isSensitiveDocumentKey(key)) continue;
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
 * serialization or external emission, guarding against circular references
 * while preserving Date and ObjectId instances.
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
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (
    Buffer.isBuffer(value) ||
    ArrayBuffer.isView(value) ||
    typeof value.toHexString === 'function'
  ) {
    return value;
  }
  if (activeAncestors.has(value)) {
    return undefined;
  }

  activeAncestors.add(value);
  try {
    const cleaned = {};
    for (const [key, entry] of Object.entries(value)) {
      if (isSensitiveDocumentKey(key) || FORBIDDEN_OBJECT_KEYS.has(key)) {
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

export function sanitizeAstBlocks(blocks = [], activeAncestors = new WeakSet()) {
  if (!Array.isArray(blocks) || activeAncestors.has(blocks)) return;
  activeAncestors.add(blocks);

  try {
    for (const node of blocks) {
      if (!node || typeof node !== 'object' || activeAncestors.has(node)) continue;
      activeAncestors.add(node);

      try {
        node.content =
          node.type === 'code'
            ? sanitizeCodeText(node.content)
            : sanitizePlainText(node.content);

        node.attributes = sanitizeAttributes(node.attributes);

        if (Array.isArray(node.children) && node.children.length > 0) {
          sanitizeAstBlocks(node.children, activeAncestors);
        }
      } finally {
        activeAncestors.delete(node);
      }
    }
  } finally {
    activeAncestors.delete(blocks);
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
