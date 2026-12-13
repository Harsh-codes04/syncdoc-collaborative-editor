import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import Document from '../models/Document.js';
import { countBlocks } from '../utils/astValidator.js';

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

export async function createDocument(req, res) {
  const { title, owner, rootBlocks } = req.body ?? {};
  const docTitle =
    typeof title === 'string' && title.trim() ? title.trim() : 'Untitled Technical Spec';
  const docOwner =
    typeof owner === 'string' && owner.trim() ? owner.trim() : 'Anonymous';

  const document = new Document({
    title: docTitle,
    owner: docOwner,
    rootBlocks: Array.isArray(rootBlocks) ? rootBlocks : createDefaultBlocks(docTitle),
  });

  await document.save();
  res.status(201).json(document);
}

export async function listDocuments(_req, res) {
  const documents = await Document.find({}, 'title owner version rootBlocks createdAt updatedAt')
    .sort({ updatedAt: -1 })
    .lean();

  const summaries = documents.map((doc) => ({
    _id: doc._id,
    title: doc.title,
    owner: doc.owner,
    version: doc.version,
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
    blockCount: countBlocks(doc.rootBlocks),
  }));

  res.json(summaries);
}

export async function getDocumentById(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid document ID' });
  }

  const document = await Document.findById(id).lean();
  if (!document) {
    return res.status(404).json({ error: 'Document not found' });
  }

  res.json(document);
}

export async function updateDocument(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid document ID' });
  }

  const document = await Document.findById(id);
  if (!document) {
    return res.status(404).json({ error: 'Document not found' });
  }

  const { title, owner, rootBlocks } = req.body ?? {};

  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Document title must be a non-empty string' });
    }
    document.title = title.trim();
  }

  if (owner !== undefined) {
    if (typeof owner !== 'string' || !owner.trim()) {
      return res.status(400).json({ error: 'Document owner must be a non-empty string' });
    }
    document.owner = owner.trim();
  }

  if (rootBlocks !== undefined) {
    document.rootBlocks = rootBlocks;
    document.markModified('rootBlocks');
  }

  document.version = (document.version || 1) + 1;

  await document.save();
  res.json(document);
}

export async function deleteDocument(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid document ID' });
  }

  const deleted = await Document.findByIdAndDelete(id);
  if (!deleted) {
    return res.status(404).json({ error: 'Document not found' });
  }

  res.json({ message: 'Document deleted', _id: deleted._id });
}
