import { Router } from 'express';
import { authenticateToken } from '../middleware/auth';
import { deleteChat, getChat, getChats } from '../controllers/chatController';

const router = Router();

// Same access as notes: any signed-in user (Grátis or Pro)
router.use(authenticateToken);

router.get('/', getChats);
router.get('/:id', getChat);
router.delete('/:id', deleteChat);

export default router;
