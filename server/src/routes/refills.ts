import { Router, Response } from 'express';
import { query } from '../db';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, requireContentWriter, CircleRequest } from '../middleware/circle';
import { broadcastToCircle } from '../lib/broadcaster';
import { logChange } from '../lib/changeLog';

/** Refills left, prescription end and pickups. Mounted on /api/medications, beside the stock. */
const router = Router();
const guard = [authMiddleware, circleMiddleware, requireContentWriter];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_REFILLS = 99;
const MAX_PICKED = 100000;

const bad = (res: Response) => res.status(400).json({ success: false, error: 'Invalid refill details' });
const done = async (req: CircleRequest, res: Response, row: { name: string; stock_quantity: unknown } | undefined, action: string) => {
    if (!row) return res.status(404).json({ success: false, error: 'Medication not found' });
    await broadcastToCircle(req.circleId!, { type: 'update', entity: 'medications', action: 'updated' });
    await logChange(req.circleId!, req.userId, { source: 'medications', action, title: row.name, ...(action === 'stock' ? { stock: row.stock_quantity } : {}) });
    return res.json({ success: true, data: row });
};
const failed = (res: Response, error: unknown) => {
    console.error('Refill error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
};

router.put('/:id/refill-info', ...guard, async (req: CircleRequest, res: Response) => {
    const { refills_left: refills = null, prescription_ends: ends = null, pharmacy = null } = req.body ?? {};
    if (!UUID_RE.test(String(req.params.id))
        || (refills !== null && (!Number.isInteger(refills) || refills < 0 || refills > MAX_REFILLS))
        || (ends !== null && (typeof ends !== 'string' || !DATE_RE.test(ends)))
        || (pharmacy !== null && typeof pharmacy !== 'string')) return bad(res);
    try {
        const { rows } = await query(
            'UPDATE medications SET refills_left = $3, prescription_ends = $4, pharmacy = $5 WHERE id = $1 AND circle_id = $2 RETURNING *',
            [req.params.id, req.circleId, refills, ends, pharmacy?.trim().slice(0, 100) || null]
        );
        return await done(req, res, rows[0], 'refills');
    } catch (error) {
        return failed(res, error);
    }
});

// Picked up at the pharmacy: added to what is left, and one refill fewer.
router.post('/:id/refill', ...guard, async (req: CircleRequest, res: Response) => {
    const quantity = req.body?.quantity;
    if (!UUID_RE.test(String(req.params.id)) || typeof quantity !== 'number' || !(quantity > 0) || quantity > MAX_PICKED) return bad(res);
    try {
        const { rows } = await query(
            `UPDATE medications SET stock_quantity = COALESCE(stock_quantity, 0) + $3, stock_updated_at = CURRENT_TIMESTAMP,
                 refills_left = GREATEST(refills_left - 1, 0), last_filled = CURRENT_DATE
             WHERE id = $1 AND circle_id = $2 RETURNING *`,
            [req.params.id, req.circleId, Math.round(quantity * 100) / 100]
        );
        return await done(req, res, rows[0], 'stock');
    } catch (error) {
        return failed(res, error);
    }
});

export default router;
