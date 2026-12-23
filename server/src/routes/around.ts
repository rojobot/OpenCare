import { Router, Response } from 'express';
import { query } from '../db';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, CircleRequest } from '../middleware/circle';
import { clients, deviceClients } from '../lib/broadcaster';
import { announce, endSession } from '../lib/sessions';

/** Who's around: who uses this circle now, on which devices, and who else can look in. Every member sees it. */
const router = Router();
router.use(authMiddleware, circleMiddleware);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_DAYS = 7;

router.get('/now', async (req: CircleRequest, res: Response) => {
    try {
        const { rows } = await query('SELECT m.user_id, u.name, u.avatar_url FROM circle_members m JOIN users u ON u.id = m.user_id WHERE m.circle_id = $1 ORDER BY u.name', [req.circleId]);
        res.json({ success: true, data: rows.filter((r) => clients.has(r.user_id)) });
    } catch (error) {
        console.error('Around now error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/', async (req: CircleRequest, res: Response) => {
    try {
        const [members, sessions, tablets, links] = await Promise.all([
            query('SELECT m.user_id, m.role, u.name, u.avatar_url FROM circle_members m JOIN users u ON u.id = m.user_id WHERE m.circle_id = $1 ORDER BY u.name', [req.circleId]),
            query(
                `SELECT s.id, s.user_id, s.device, s.last_used_at FROM user_sessions s JOIN circle_members m ON m.user_id = s.user_id AND m.circle_id = $1
                 WHERE s.revoked_at IS NULL AND s.last_used_at > CURRENT_TIMESTAMP::timestamp - make_interval(days => $2) ORDER BY s.last_used_at DESC`, [req.circleId, SESSION_DAYS]),
            query('SELECT id, name, kind, last_seen_at FROM kiosk_devices WHERE circle_id = $1 AND revoked_at IS NULL ORDER BY name', [req.circleId]),
            query('SELECT id, display_name, role_label, expires_at, last_used_at FROM caregiver_links WHERE circle_id = $1 AND NOT revoked AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP) ORDER BY display_name', [req.circleId]),
        ]);
        res.json({ success: true, data: {
            people: members.rows.map((m) => ({
                ...m, online: clients.has(m.user_id),
                devices: sessions.rows.filter((s) => s.user_id === m.user_id).map((s) => ({ id: s.id, device: s.device, last_used_at: s.last_used_at, current: s.id === req.sessionId })),
            })),
            tablets: tablets.rows,
            tablet_online: deviceClients.has(req.circleId!),
            links: links.rows,
        } });
    } catch (error) {
        console.error('Around error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Your own devices; an administrator can sign out anyone of the circle.
router.post('/devices/:id/sign-out', async (req: CircleRequest, res: Response) => {
    if (!UUID_RE.test(String(req.params.id))) return res.status(404).json({ success: false, error: 'Device not found' });
    try {
        const { rows } = await query(
            `SELECT s.user_id FROM user_sessions s JOIN circle_members m ON m.user_id = s.user_id AND m.circle_id = $2
             WHERE s.id = $1 AND s.revoked_at IS NULL AND (s.user_id = $3 OR $4)`, [req.params.id, req.circleId, req.userId, req.circleRole === 'admin']
        );
        if (!rows[0]) return res.status(404).json({ success: false, error: 'Device not found' });
        await endSession(String(req.params.id));
        await announce(rows[0].user_id);
        return res.json({ success: true });
    } catch (error) {
        console.error('Sign out device error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
