import { Router, Response } from 'express';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, requireAdmin, CircleRequest } from '../middleware/circle';
import { cleanWatch, loadWatch, saveWatch } from '../lib/dayWatch';
import { isMailConfigured } from '../lib/mailer';

/** Settings of the routine alerts and the morning question (lib/dayWatch). */
const router = Router();
router.use(authMiddleware, circleMiddleware, requireAdmin);

router.get('/', async (req: CircleRequest, res: Response) => {
    try {
        res.json({ success: true, data: { settings: await loadWatch(req.circleId!), can_email: isMailConfigured() } });
    } catch (error) {
        console.error('Day watch load error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.put('/', async (req: CircleRequest, res: Response) => {
    const patch = cleanWatch((req.body ?? {}) as Record<string, unknown>);
    if (!patch) return res.status(400).json({ success: false, error: 'Invalid settings' });
    try {
        return res.json({ success: true, data: { settings: await saveWatch(req.circleId!, patch), can_email: isMailConfigured() } });
    } catch (error) {
        console.error('Day watch save error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
