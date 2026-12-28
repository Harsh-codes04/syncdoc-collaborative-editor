import { Router } from 'express';
import {
  createDocument,
  listDocuments,
  getDocumentById,
  unlockDocument,
  updateDocument,
  deleteDocument,
  exportDocument,
} from '../controllers/documentController.js';
import {
  authRateLimiter,
  guardAccessKeyHeaderRateLimit,
} from '../middleware/security.js';

const router = Router();

router.post('/', createDocument);
router.get('/', listDocuments);
router.get('/:id/export', guardAccessKeyHeaderRateLimit, exportDocument);
router.get('/:id', guardAccessKeyHeaderRateLimit, getDocumentById);
router.post('/:id/unlock', authRateLimiter, unlockDocument);
router.put('/:id', guardAccessKeyHeaderRateLimit, updateDocument);
router.delete('/:id', guardAccessKeyHeaderRateLimit, deleteDocument);

export default router;
