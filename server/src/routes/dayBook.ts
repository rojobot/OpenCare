import { Router, Response } from 'express';
import { query, getClient } from '../db';
import { CARE_WORKER_ROLES, CircleRole } from '../middleware/circle';
import { allowDeviceOr, kioskOrMember, kioskSender, KioskRequest } from '../middleware/kioskDevice';
import { broadcastToCircle } from '../lib/broadcaster';
import { logChange, type ChangeSource } from '../lib/changeLog';
import { applyIntakeStatus, fetchIntakeForUpdate } from '../lib/intakes';
import { loadDayBook, ROUTINE_CATEGORY } from '../lib/dayBook';

/** The Day Book tablet style: its page data, and the few things the resident can change. */
const router = Router();
const READERS: CircleRole[] = ['admin', 'family', ...CARE_WORKER_ROLES, 'viewer'];
const WRITERS: CircleRole[] = ['admin', 'family', ...CARE_WORKER_ROLES];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long an item added on the tablet can be taken back. */
const UNDO_SECONDS = 60;

const fail = (res: Response, what: string, error: unknown) => {
    console.error(`Day Book ${what} error:`, error);
    res.status(500).json({ success: false, error: 'Internal server error' });
};

/** A paired tablet has no user account: the change is logged under the resident's name. */
async function logFromTablet(req: KioskRequest, data: { source: ChangeSource; action: string; title: unknown }): Promise<void> {
    if (req.userId) return logChange(req.circleId!, req.userId, data);
    await query(
        `INSERT INTO journal_entries (circle_id, author_name, type, data)
         SELECT $1, COALESCE((SELECT LEFT(first_name, 100) FROM care_recipients WHERE circle_id = $1), 'Kiosk'), 'log', $2::jsonb`,
        [req.circleId, JSON.stringify({ ...data, sender: await kioskSender(req) })]
    );
    await broadcastToCircle(req.circleId!, { type: 'update', entity: 'journal', action: 'created' });
}

router.get('/', kioskOrMember(), allowDeviceOr(...READERS), async (req: KioskRequest, res: Response) => {
    try {
        res.json({ success: true, data: await loadDayBook(req.circleId!) });
    } catch (error) {
        fail(res, 'load', error);
    }
});

// Only routine items: the family's own chores cannot be reached from the tablet.
router.put('/routine/:id', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id) || typeof req.body?.done !== 'boolean') return res.status(400).json({ success: false, error: 'Invalid request' });
    try {
        const done: boolean = req.body.done;
        const result = await query(
            `UPDATE tasks SET is_completed = $1, completed_at = CASE WHEN $1 THEN CURRENT_TIMESTAMP::timestamp END, completed_by = NULL
             WHERE id = $2 AND circle_id = $3 AND category = $4 RETURNING title`,
            [done, id, req.circleId, ROUTINE_CATEGORY]
        );
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Task not found' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'tasks', action: 'updated' });
        await logFromTablet(req, { source: 'tasks', action: done ? 'completed' : 'reopened', title: result.rows[0].title });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'routine', error);
    }
});

// Takes back a tick made by mistake: today's doses, and only those ticked on a tablet or phone.
router.post('/intakes/undo', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const ids = (Array.isArray(req.body?.intake_ids) ? req.body.intake_ids as unknown[] : [])
        .filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)).slice(0, 50);
    if (ids.length === 0) return res.status(400).json({ success: false, error: 'intake_ids required' });
    const client = await getClient();
    try {
        await client.query('BEGIN');
        const own = await client.query(
            `SELECT id FROM medication_intakes WHERE id = ANY($1::uuid[]) AND circle_id = $2 AND status = 'taken'
               AND confirmed_source IN ('kiosk', 'phone') AND due_at::date = CURRENT_DATE FOR UPDATE`,
            [ids, req.circleId]
        );
        const recipient = await client.query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [req.circleId]);
        const author = { name: (recipient.rows[0]?.first_name as string | undefined) || 'Kiosk', sender: await kioskSender(req) };
        for (const row of own.rows as { id: string }[]) {
            const intake = await fetchIntakeForUpdate(client, row.id, req.circleId!);
            if (intake) await applyIntakeStatus(client, intake, 'pending', author, req.kioskDevice?.kind ?? 'kiosk');
        }
        await client.query('COMMIT');
        if (own.rows.length > 0) {
            await broadcastToCircle(req.circleId!, { type: 'update', entity: 'intakes', action: 'updated' });
            await broadcastToCircle(req.circleId!, { type: 'update', entity: 'journal', action: 'updated' });
        }
        return res.json({ success: true, data: { undone: own.rows.length } });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        return fail(res, 'undo', error);
    } finally {
        client.release();
    }
});

router.post('/shopping', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
    if (!name) return res.status(400).json({ success: false, error: 'name is required' });
    try {
        // Touching "Eggs" twice must not buy them twice.
        const existing = await query('SELECT id FROM shopping_items WHERE circle_id = $1 AND LOWER(name) = LOWER($2) AND NOT is_checked LIMIT 1', [req.circleId, name]);
        if (existing.rows[0]) return res.json({ success: true, data: { id: existing.rows[0].id, already: true } });
        const result = await query(
            `INSERT INTO shopping_items (circle_id, name, category, added_by) VALUES ($1, $2, 'other', $3) RETURNING id`,
            [req.circleId, name, req.userId ?? null]
        );
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'shopping', action: 'created' });
        await logFromTablet(req, { source: 'shopping', action: 'created', title: name });
        return res.json({ success: true, data: { id: result.rows[0].id, already: false } });
    } catch (error) {
        return fail(res, 'shopping add', error);
    }
});

router.put('/shopping/:id', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id) || typeof req.body?.checked !== 'boolean') return res.status(400).json({ success: false, error: 'Invalid request' });
    try {
        const result = await query('UPDATE shopping_items SET is_checked = $1 WHERE id = $2 AND circle_id = $3 RETURNING name', [req.body.checked, id, req.circleId]);
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Item not found' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'shopping', action: 'updated' });
        await logFromTablet(req, { source: 'shopping', action: req.body.checked ? 'checked' : 'unchecked', title: result.rows[0].name });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'shopping tick', error);
    }
});

// "Undo" right after adding. Older items are the family's to remove.
router.post('/shopping/:id/undo', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid request' });
    try {
        const result = await query(
            `DELETE FROM shopping_items WHERE id = $1 AND circle_id = $2 AND added_by IS NOT DISTINCT FROM $3::uuid
               AND created_at > CURRENT_TIMESTAMP::timestamp - make_interval(secs => $4) RETURNING name`,
            [id, req.circleId, req.userId ?? null, UNDO_SECONDS]
        );
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Item not found' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'shopping', action: 'deleted' });
        await logFromTablet(req, { source: 'shopping', action: 'deleted', title: result.rows[0].name });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'shopping undo', error);
    }
});

export default router;
