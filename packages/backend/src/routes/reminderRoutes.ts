import { Router, Request, Response, NextFunction } from 'express';
import {
  createReminder,
  deleteReminderHandler,
  getReminders,
  replaceReminders,
} from '../controllers/reminderController';
import { authenticateToken } from '../middleware/auth';
import { requirePro } from '../middleware/requireSubscription';

const router = Router({ mergeParams: true });

// Lembretes go out by WhatsApp or by call, which are Pro. Reading and
// removing them stays open, so a Grátis user can clear old ones.
const proToSetReminders = requirePro('reminder_channels');
const proUnlessClearing = (req: Request, res: Response, next: NextFunction) => {
  const reminders = (req.body as { reminders?: unknown } | undefined)?.reminders;
  if (Array.isArray(reminders) && reminders.length === 0) {
    next();
    return;
  }
  void proToSetReminders(req, res, next);
};

router.get('/', authenticateToken, getReminders);
router.post('/', authenticateToken, proToSetReminders, createReminder);
router.put('/', authenticateToken, proUnlessClearing, replaceReminders);
router.delete('/:id', authenticateToken, deleteReminderHandler);

export default router;
