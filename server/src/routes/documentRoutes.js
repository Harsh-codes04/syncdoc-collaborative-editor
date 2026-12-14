import { Router } from 'express';
import {
  createDocument,
  listDocuments,
  getDocumentById,
  unlockDocument,
  updateDocument,
  deleteDocument,
} from '../controllers/documentController.js';
import { authRateLimiter } from '../middleware/security.js';

const router = Router();

router.post('/', createDocument);
router.get('/', listDocuments);
router.get('/:id', getDocumentById);
router.post('/:id/unlock', authRateLimiter, unlockDocument);
router.put('/:id', updateDocument);
router.delete('/:id', deleteDocument);

export default router;
