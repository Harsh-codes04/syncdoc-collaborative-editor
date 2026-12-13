import { Router } from 'express';
import {
  createDocument,
  listDocuments,
  getDocumentById,
  updateDocument,
  deleteDocument,
} from '../controllers/documentController.js';

const router = Router();

router.post('/', createDocument);
router.get('/', listDocuments);
router.get('/:id', getDocumentById);
router.put('/:id', updateDocument);
router.delete('/:id', deleteDocument);

export default router;
