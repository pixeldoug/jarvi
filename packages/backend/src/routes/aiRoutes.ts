import { Router } from 'express';
import { authenticateToken } from '../middleware/auth';
import { handleChat, handleRewrite } from '../controllers/aiController';

const router = Router();

router.post('/chat', authenticateToken, handleChat);
router.post('/rewrite', authenticateToken, handleRewrite);

export default router;
