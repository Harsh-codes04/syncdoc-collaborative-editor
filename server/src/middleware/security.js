import { rateLimit } from 'express-rate-limit';

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const MAX_ACCESS_KEY_HEADER_LENGTH = 256;

export function hasDangerousKey(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some(hasDangerousKey);
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || FORBIDDEN_KEYS.has(key)) {
      return true;
    }
    if (hasDangerousKey(value[key])) {
      return true;
    }
  }
  return false;
}

export function stripDangerousKeys(value) {
  if (Array.isArray(value)) {
    return value.map(stripDangerousKeys);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const clean = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith('$') || key.includes('.') || FORBIDDEN_KEYS.has(key)) {
      continue;
    }
    clean[key] = stripDangerousKeys(entry);
  }
  return clean;
}

export function sanitizeRequestInputs(req, res, next) {
  const accessKeyHeader = req.headers?.['x-doc-access-key'];
  if (
    Array.isArray(accessKeyHeader) ||
    (typeof accessKeyHeader === 'string' && accessKeyHeader.length > MAX_ACCESS_KEY_HEADER_LENGTH)
  ) {
    return res.status(400).json({ error: 'Invalid access key header' });
  }

  if (hasDangerousKey(req.query) || hasDangerousKey(req.params)) {
    return res.status(400).json({ error: 'Invalid characters in request parameters' });
  }
  if (req.body && typeof req.body === 'object') {
    req.body = stripDangerousKeys(req.body);
  }
  return next();
}

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 240,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' },
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many access attempts. Please try again later.' },
});

/**
 * Applies strict auth rate limiting whenever an endpoint receives an
 * `x-doc-access-key` header, preventing key brute-forcing outside `/unlock`.
 */
export function guardAccessKeyHeaderRateLimit(req, res, next) {
  const headerValue =
    typeof req.get === 'function'
      ? req.get('x-doc-access-key')
      : req.headers?.['x-doc-access-key'];
  if (typeof headerValue === 'string' && headerValue.trim() !== '') {
    return authRateLimiter(req, res, next);
  }
  return next();
}
