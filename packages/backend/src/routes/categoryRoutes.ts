import { Router } from 'express';
import {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  reorderCategories,
} from '../controllers/categoryController';
import { authenticateToken } from '../middleware/auth';

const router = Router();

// Category routes (all require authentication + active subscription)
router.get('/', authenticateToken, getCategories);
router.post('/', authenticateToken, createCategory);
router.patch('/reorder', authenticateToken, reorderCategories);
router.put('/:id', authenticateToken, updateCategory);
router.delete('/:id', authenticateToken, deleteCategory);

export default router;
