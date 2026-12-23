import { Router, Response } from 'express';
import { query } from '../db';
import { authMiddleware } from '../middleware/auth';
import { CARE_WORKER_ROLES, circleMiddleware, requireContentWriter, requireRole, CircleRequest } from '../middleware/circle';
import { broadcastToCircle } from '../lib/broadcaster';
import { logChange } from '../lib/changeLog';
import { langFromRequest, pick } from '../lib/i18n';
import { cleanInfoList, LIST_COLUMNS, MAX_LISTS } from '../lib/infoLists';

/** The information lists the resident reads on the tablet: written by administrators and family, read by the circle except neighbours, as for documents. */
const router = Router();
router.use(authMiddleware, circleMiddleware);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (res: Response, what: string, error: unknown) => {
    console.error(`Information list ${what} error:`, error);
    res.status(500).json({ success: false, error: 'Internal server error' });
};

router.get('/', requireRole('admin', 'family', ...CARE_WORKER_ROLES, 'viewer'), async (req: CircleRequest, res: Response) => {
    try {
        const { rows } = await query(`SELECT ${LIST_COLUMNS} FROM info_lists WHERE circle_id = $1 ORDER BY LOWER(title)`, [req.circleId]);
        res.json({ success: true, data: rows });
    } catch (error) {
        fail(res, 'read', error);
    }
});

router.post('/', requireContentWriter, async (req: CircleRequest, res: Response) => {
    const list = cleanInfoList(req.body);
    if (!list) return res.status(400).json({ success: false, error: 'Invalid list' });
    try {
        const count = await query('SELECT COUNT(*)::int AS n FROM info_lists WHERE circle_id = $1', [req.circleId]);
        if (count.rows[0].n >= MAX_LISTS) return res.status(400).json({ success: false, error: 'Too many lists' });
        const { rows } = await query(
            `INSERT INTO info_lists (circle_id, title, on_tablet, items, updated_by_name)
             VALUES ($1, $2, $3, $4::jsonb, (SELECT LEFT(name, 100) FROM users WHERE id = $5)) RETURNING ${LIST_COLUMNS}`,
            [req.circleId, list.title, list.on_tablet, JSON.stringify(list.items), req.userId]
        );
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'info_lists', action: 'created' });
        await logChange(req.circleId!, req.userId, { source: 'lists', action: 'created', title: list.title });
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        return fail(res, 'create', error);
    }
});

// The whole list is saved at once: two people editing must not silently undo each other.
router.put('/:id', requireContentWriter, async (req: CircleRequest, res: Response) => {
    const id = String(req.params.id);
    const list = cleanInfoList(req.body);
    if (!UUID_RE.test(id) || !list || !Number.isInteger(req.body.version)) return res.status(400).json({ success: false, error: 'Invalid list' });
    try {
        const { rows } = await query(
            `UPDATE info_lists SET title = $3, on_tablet = $4, items = $5::jsonb, updated_by_name = (SELECT LEFT(name, 100) FROM users WHERE id = $6),
                 version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND circle_id = $2 AND version = $7 RETURNING ${LIST_COLUMNS}`,
            [id, req.circleId, list.title, list.on_tablet, JSON.stringify(list.items), req.userId, req.body.version]
        );
        if (!rows[0]) {
            const current = await query('SELECT updated_by_name FROM info_lists WHERE id = $1 AND circle_id = $2', [id, req.circleId]);
            return current.rows[0]
                ? res.status(409).json({ success: false, error: pick(langFromRequest(req), {
                    fr: `${current.rows[0].updated_by_name ?? "Quelqu'un"} vient de modifier cette liste. Fermez cette fenêtre, puis rouvrez la liste pour voir ses changements.`,
                    en: `${current.rows[0].updated_by_name ?? 'Someone'} has just changed this list. Close this window and open the list again to see their changes.`,
                    es: `${current.rows[0].updated_by_name ?? 'Alguien'} acaba de cambiar esta lista. Cierre esta ventana y vuelva a abrir la lista para ver sus cambios.`,
                    de: `${current.rows[0].updated_by_name ?? 'Jemand'} hat diese Liste gerade geändert. Schliessen Sie dieses Fenster und öffnen Sie die Liste neu.`,
                }) })
                : res.status(404).json({ success: false, error: 'List not found' });
        }
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'info_lists', action: 'updated' });
        await logChange(req.circleId!, req.userId, { source: 'lists', action: 'updated', title: list.title });
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        return fail(res, 'save', error);
    }
});

router.delete('/:id', requireContentWriter, async (req: CircleRequest, res: Response) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid request' });
    try {
        const { rows } = await query('DELETE FROM info_lists WHERE id = $1 AND circle_id = $2 RETURNING title', [id, req.circleId]);
        if (!rows[0]) return res.status(404).json({ success: false, error: 'List not found' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'info_lists', action: 'deleted' });
        await logChange(req.circleId!, req.userId, { source: 'lists', action: 'deleted', title: rows[0].title });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'delete', error);
    }
});

export default router;
