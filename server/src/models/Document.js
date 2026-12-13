import mongoose from 'mongoose';
import { BLOCK_TYPES, validateAndNormalizeAst } from '../utils/astValidator.js';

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
  }
);

DocumentSchema.pre('save', async function () {
  validateAndNormalizeAst(this.rootBlocks);
  this.markModified('rootBlocks');
});

const Document = mongoose.model('Document', DocumentSchema);

export default Document;
export { BlockNodeSchema, DocumentSchema };
