import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import Document from '../models/Document.js';
import { AstValidationError, countBlocks } from '../utils/astValidator.js';
import { exportDocumentAst, normalizeExportOptions } from '../utils/documentExporter.js';
import {
  hashAccessKey,
  redactSensitiveFields,
  sanitizePlainText,
  verifyAccessKey,
} from '../utils/sanitizer.js';

const MAX_ACCESS_KEY_LENGTH = 256;

export function applyPrivateResponseHeaders(res) {
  if (typeof res?.setHeader !== 'function') return;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'x-doc-access-key');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function createDefaultBlocks(title) {
  return [
    {
      blockId: uuidv4(),
      type: 'heading',
      content: title || 'Untitled Technical Spec',
      attributes: { level: 1 },
      parentId: null,
      order: 0,
      children: [],
    },
    {
      blockId: uuidv4(),
      type: 'paragraph',
      content: 'Outline architecture decisions, API contracts, and implementation notes.',
      attributes: {},
      parentId: null,
      order: 1,
      children: [],
    },
  ];
}

export async function authorizeDocumentAccess(id, providedKey, DocumentModel = Document) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return { errorStatus: 400, errorMessage: 'Invalid document ID' };
  }

  const document = await DocumentModel.findById(id).select('+accessKeyHash +accessSalt');
  if (!document) {
    return { errorStatus: 404, errorMessage: 'Document not found' };
  }

  if (document.visibility === 'private') {
    const valid = verifyAccessKey(
      typeof providedKey === 'string' ? providedKey.trim() : '',
      document.accessSalt,
      document.accessKeyHash
    );
    if (!valid) {
      return {
        errorStatus: 403,
        errorMessage: 'Access denied: valid access key required',
        requiresKey: true,
      };
    }
  }

  return { document };
}

export async function createDocument(req, res) {
  const { title, owner, rootBlocks, visibility, accessKey } = req.body ?? {};
  const docTitle = sanitizePlainText(title).trim() || 'Untitled Technical Spec';
  const docOwner = sanitizePlainText(owner).trim() || 'Anonymous';
  const docVisibility = visibility === 'private' ? 'private' : 'workspace';

  let keyRecord = { salt: null, hash: null };
  if (docVisibility === 'private') {
    const trimmedKey = typeof accessKey === 'string' ? accessKey.trim() : '';
    if (trimmedKey.length < 6 || trimmedKey.length > MAX_ACCESS_KEY_LENGTH) {
      return res.status(400).json({
        error: 'Private documents require an access key between 6 and 256 characters',
      });
    }
    keyRecord = hashAccessKey(trimmedKey);
  }

  const document = new Document({
    title: docTitle,
    owner: docOwner,
    visibility: docVisibility,
    accessSalt: keyRecord.salt,
    accessKeyHash: keyRecord.hash,
    rootBlocks: Array.isArray(rootBlocks) ? rootBlocks : createDefaultBlocks(docTitle),
  });

  await document.save();
  if (docVisibility === 'private') {
    applyPrivateResponseHeaders(res);
  }
  res.status(201).json(redactSensitiveFields(document.toJSON()));
}

export async function listDocuments(_req, res) {
  // Private documents stay strictly hidden from workspace listings.
  const documents = await Document.find(
    { visibility: { $ne: 'private' } },
    'title owner visibility version rootBlocks createdAt updatedAt'
  )
    .sort({ updatedAt: -1 })
    .lean();

  const summaries = documents.map((doc) => ({
    _id: doc._id,
    title: doc.title,
    owner: doc.owner,
    visibility: doc.visibility || 'workspace',
    version: doc.version,
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
    blockCount: countBlocks(doc.rootBlocks),
  }));

  res.json(summaries);
}

export async function getDocumentById(req, res) {
  const result = await authorizeDocumentAccess(
    req.params.id,
    req.get('x-doc-access-key')
  );
  if (result.errorStatus) {
    if (result.requiresKey) {
      applyPrivateResponseHeaders(res);
    }
    return res.status(result.errorStatus).json({
      error: result.errorMessage,
      ...(result.requiresKey ? { requiresKey: true } : {}),
    });
  }

  if (result.document.visibility === 'private') {
    applyPrivateResponseHeaders(res);
  }
  res.json(redactSensitiveFields(result.document.toJSON()));
}

export async function unlockDocument(req, res) {
  const providedKey = typeof req.body?.accessKey === 'string' ? req.body.accessKey : '';
  if (providedKey.length > MAX_ACCESS_KEY_LENGTH) {
    applyPrivateResponseHeaders(res);
    return res.status(400).json({ error: 'Invalid access key length' });
  }

  const result = await authorizeDocumentAccess(req.params.id, providedKey);
  if (result.errorStatus) {
    if (result.requiresKey) {
      applyPrivateResponseHeaders(res);
    }
    return res.status(result.errorStatus).json({
      error: result.errorMessage,
      ...(result.requiresKey ? { requiresKey: true } : {}),
    });
  }

  applyPrivateResponseHeaders(res);
  res.json({
    authorized: true,
    document: redactSensitiveFields(result.document.toJSON()),
  });
}

export async function updateDocument(req, res) {
  const result = await authorizeDocumentAccess(
    req.params.id,
    req.get('x-doc-access-key')
  );
  if (result.errorStatus) {
    if (result.requiresKey) {
      applyPrivateResponseHeaders(res);
    }
    return res.status(result.errorStatus).json({
      error: result.errorMessage,
      ...(result.requiresKey ? { requiresKey: true } : {}),
    });
  }

  const { document } = result;
  const wasPrivate = document.visibility === 'private';
  let rotatedAccessKey = false;
  const { title, owner, rootBlocks, visibility, accessKey } = req.body ?? {};

  if (title !== undefined) {
    const cleanTitle = sanitizePlainText(title).trim();
    if (!cleanTitle) {
      return res.status(400).json({ error: 'Document title must be a non-empty string' });
    }
    document.title = cleanTitle;
  }

  if (owner !== undefined) {
    const cleanOwner = sanitizePlainText(owner).trim();
    if (!cleanOwner) {
      return res.status(400).json({ error: 'Document owner must be a non-empty string' });
    }
    document.owner = cleanOwner;
  }

  if (visibility === 'private') {
    if (typeof accessKey === 'string' && accessKey.trim().length > 0) {
      const trimmedKey = accessKey.trim();
      if (trimmedKey.length < 6 || trimmedKey.length > MAX_ACCESS_KEY_LENGTH) {
        return res.status(400).json({
          error: 'Private documents require an access key between 6 and 256 characters',
        });
      }
      const { salt, hash } = hashAccessKey(trimmedKey);
      document.accessSalt = salt;
      document.accessKeyHash = hash;
      rotatedAccessKey = true;
    } else if (!document.accessKeyHash) {
      return res.status(400).json({
        error: 'Private documents require an access key between 6 and 256 characters',
      });
    }
    document.visibility = 'private';
  } else if (visibility === 'workspace') {
    document.visibility = 'workspace';
    document.accessSalt = null;
    document.accessKeyHash = null;
  }

  if (rootBlocks !== undefined) {
    document.rootBlocks = rootBlocks;
    document.markModified('rootBlocks');
  }

  document.version = (document.version || 1) + 1;

  await document.save();
  if ((!wasPrivate && document.visibility === 'private') || rotatedAccessKey) {
    req.app?.locals?.syncGateway?.revokeRoomAccess?.(String(document._id), {
      reason: 'Access credentials updated; re-authentication required',
      requiresKey: true,
    });
  }
  if (document.visibility === 'private') {
    applyPrivateResponseHeaders(res);
  }
  res.json(redactSensitiveFields(document.toJSON()));
}

export async function deleteDocument(req, res) {
  const result = await authorizeDocumentAccess(
    req.params.id,
    req.get('x-doc-access-key')
  );
  if (result.errorStatus) {
    if (result.requiresKey) {
      applyPrivateResponseHeaders(res);
    }
    return res.status(result.errorStatus).json({
      error: result.errorMessage,
      ...(result.requiresKey ? { requiresKey: true } : {}),
    });
  }

  const deletedVisibility = result.document.visibility;
  await Document.findByIdAndDelete(result.document._id);
  req.app?.locals?.syncGateway?.revokeRoomAccess?.(String(result.document._id), {
    reason: 'Document has been deleted',
    requiresKey: false,
  });
  if (deletedVisibility === 'private') {
    applyPrivateResponseHeaders(res);
  }
  res.json({ message: 'Document deleted', _id: result.document._id });
}

function parseQueryBoolean(raw, fieldName) {
  if (raw === undefined) return undefined;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new AstValidationError(
    `Invalid boolean value "${raw}" for export option "${fieldName}". Expected true or false.`
  );
}

export function parseExportOptionsFromQuery(query = {}) {
  const rawOptions = {};
  if (query.pageSize !== undefined) {
    rawOptions.pageSize = query.pageSize;
  }
  const includeToc = parseQueryBoolean(query.includeToc, 'includeToc');
  if (includeToc !== undefined) {
    rawOptions.includeToc = includeToc;
  }
  const includeMetadata = parseQueryBoolean(query.includeMetadata, 'includeMetadata');
  if (includeMetadata !== undefined) {
    rawOptions.includeMetadata = includeMetadata;
  }
  const includeStats = parseQueryBoolean(query.includeStats, 'includeStats');
  if (includeStats !== undefined) {
    rawOptions.includeStats = includeStats;
  }
  return normalizeExportOptions(rawOptions);
}

export async function exportDocument(req, res) {
  const result = await authorizeDocumentAccess(
    req.params.id,
    req.get('x-doc-access-key')
  );
  if (result.errorStatus) {
    if (result.requiresKey) {
      applyPrivateResponseHeaders(res);
    }
    return res.status(result.errorStatus).json({
      error: result.errorMessage,
      ...(result.requiresKey ? { requiresKey: true } : {}),
    });
  }

  const format = typeof req.query?.format === 'string' ? req.query.format : 'html';
  const exportOptions = parseExportOptionsFromQuery(req.query);
  const exported = exportDocumentAst(
    redactSensitiveFields(result.document.toJSON()),
    format,
    exportOptions
  );

  res.setHeader('Content-Type', exported.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  if (result.document.visibility === 'private') {
    applyPrivateResponseHeaders(res);
  }
  if (exported.format === 'html') {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
    );
  }
  res.send(exported.buffer);
}
