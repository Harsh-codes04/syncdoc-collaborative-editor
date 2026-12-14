import { rateLimit } from 'express-rate-limit';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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
