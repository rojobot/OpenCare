import { Router, Response } from 'express';
import { query } from '../db';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, requireContentWriter, CircleRequest } from '../middleware/circle';
import { broadcastToCircle } from '../lib/broadcaster';
import { cleanPhoto, listTabletMessages, loadPhoto, MAX_TEXT } from '../lib/tabletMessages';

/** The family's side of the messages shown on the resident's tablet. */
const router = Router();
router.use(authMiddleware, circleMiddleware, requireContentWriter);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (res: Response, error: unknown) => {
    console.error('Tablet messages error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
};

router.get('/', async (req: CircleRequest, res: Response) => {
    try {
        res.json({ success: true, data: await listTabletMessages(req.circleId!) });
    } catch (error) {
        fail(res, error);
    }
});

router.post('/', async (req: CircleRequest, res: Response) => {
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const photo = cleanPhoto(req.body?.photo);
    if (photo === undefined || content.length > MAX_TEXT || (!content && !photo)) {
        return res.status(400).json({ success: false, error: 'Invalid message' });
    }
    try {
        const result = await query(
            `INSERT INTO tablet_messages (circle_id, author_user_id, author_name, content, photo)
             SELECT $1, u.id, LEFT(u.name, 100), $3, $4 FROM users u WHERE u.id = $2 RETURNING id`,
            [req.circleId, req.userId, content, photo]
        );
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'tablet_messages', action: 'created' });
        return res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        return fail(res, error);
    }
});

router.get('/:id/photo', async (req: CircleRequest, res: Response) => {
    try {
        const photo = UUID_RE.test(String(req.params.id)) ? await loadPhoto(req.circleId!, String(req.params.id)) : null;
        if (!photo) return res.status(404).json({ success: false, error: 'Photo not found' });
        return res.type(photo.type).setHeader('Cache-Control', 'private, max-age=86400').send(photo.bytes);
    } catch (error) {
        return fail(res, error);
    }
});

// The person who sent it can take it back, and so can an administrator.
router.delete('/:id', async (req: CircleRequest, res: Response) => {
    if (!UUID_RE.test(String(req.params.id))) return res.status(404).json({ success: false, error: 'Message not found' });
    try {
        const result = await query(
            'DELETE FROM tablet_messages WHERE id = $1 AND circle_id = $2 AND (author_user_id = $3 OR $4) RETURNING id',
            [req.params.id, req.circleId, req.userId, req.circleRole === 'admin']
        );
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Message not found' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'tablet_messages', action: 'deleted' });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, error);
    }
});

export default router;
