import { Router, Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import {
  createTask,
  getTasks,
  updateTask,
  deleteTask,
  restoreTask,
  toggleTaskCompletion,
  setTasksCompletion,
  setTasksOrder,
} from '../controllers/taskController';
import {
  getTaskDescriptionVersions,
  restoreTaskDescription,
} from '../controllers/taskDescriptionVersionController';
import { createTaskFromVoice } from '../controllers/watchVoiceController';
import { getWatchTasks } from '../controllers/watchTasksController';
import { authenticateToken } from '../middleware/auth';
import { enforceQuota, requirePro } from '../middleware/requireSubscription';
import subTaskRouter from './subTaskRoutes';
import reminderRouter from './reminderRoutes';

const router = Router();

// Apple Watch voice tasks: one Whisper call and one small completion each.
// Runs after authenticateToken, so `req.user` is set.
const voiceLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req: Request) => req.user?.id || (req.ip ? ipKeyGenerator(req.ip) : 'unknown'),
  message: { error: 'rate_limited' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Task routes (authenticated; Grátis counts new tasks, the watch is Pro)
router.post('/', authenticateToken, enforceQuota('task'), createTask);
router.post('/voice', authenticateToken, requirePro('watch'), voiceLimiter, createTaskFromVoice);
router.get('/', authenticateToken, getTasks);
// Apple Watch list: only overdue + today, only the fields it shows.
router.get('/watch', authenticateToken, requirePro('watch'), getWatchTasks);
router.patch('/completion', authenticateToken, setTasksCompletion);
router.patch('/order', authenticateToken, setTasksOrder);
router.put('/:id', authenticateToken, updateTask);
router.delete('/:id', authenticateToken, deleteTask);
// Undo conditionally reserves the original charge after verifying the receipt.
router.post('/:id/restore', authenticateToken, restoreTask);
router.patch('/:id/toggle', authenticateToken, toggleTaskCompletion);

// What the description said before each AI change, and going back to it
router.get('/:id/description-versions', authenticateToken, getTaskDescriptionVersions);
router.post(
  '/:id/description-versions/:versionId/restore',
  authenticateToken,
  restoreTaskDescription,
);

// Sub-task routes nested under tasks
router.use('/:taskId/subtasks', subTaskRouter);

// Reminder routes nested under tasks
router.use('/:taskId/reminders', reminderRouter);

export default router;
