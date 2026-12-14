import mongoose from 'mongoose';
import {
  AstValidationError,
  BLOCK_TYPES,
  validateAndNormalizeAst,
} from '../utils/astValidator.js';
import { sanitizeAstBlocks, sanitizePlainText } from '../utils/sanitizer.js';

const BlockNodeSchema = new mongoose.Schema(
  {
    blockId: {
      type: String,
      required: [true, 'blockId is required on every AST node'],
    },
    type: {
      type: String,
      enum: BLOCK_TYPES,
      required: [true, 'block type is required'],
    },
    content: {
      type: String,
      default: '',
    },
    attributes: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    parentId: {
      type: String,
      default: null,
    },
    order: {
      type: Number,
      default: 0,
    },
  },
  { _id: false }
);

BlockNodeSchema.add({
  children: {
    type: [BlockNodeSchema],
    default: () => [],
  },
});

const DocumentSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Document title is required'],
      trim: true,
      default: 'Untitled Technical Spec',
    },
    owner: {
      type: String,
      trim: true,
      default: 'Anonymous',
    },
    visibility: {
      type: String,
      enum: ['workspace', 'private'],
      default: 'workspace',
    },
    accessKeyHash: {
      type: String,
      select: false,
      default: null,
    },
    accessSalt: {
      type: String,
      select: false,
      default: null,
    },
    rootBlocks: {
      type: [BlockNodeSchema],
      default: () => [],
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        delete ret.accessKeyHash;
        delete ret.accessSalt;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.__v;
        delete ret.accessKeyHash;
        delete ret.accessSalt;
        return ret;
      },
    },
  }
);

DocumentSchema.pre('save', async function () {
  this.title = sanitizePlainText(this.title).trim() || 'Untitled Technical Spec';
  this.owner = sanitizePlainText(this.owner).trim() || 'Anonymous';

  if (this.visibility === 'private' && (!this.accessKeyHash || !this.accessSalt)) {
    throw new AstValidationError('Private documents require an access key');
  }

  sanitizeAstBlocks(this.rootBlocks);
  validateAndNormalizeAst(this.rootBlocks);
  this.markModified('rootBlocks');
});

const Document = mongoose.model('Document', DocumentSchema);

export default Document;
export { BlockNodeSchema, DocumentSchema };
