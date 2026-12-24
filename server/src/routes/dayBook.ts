import { Router, Response } from 'express';
import { query, getClient } from '../db';
import { CARE_WORKER_ROLES, CircleRole } from '../middleware/circle';
import { allowDeviceOr, kioskOrMember, kioskSender, requireDevice, KioskRequest } from '../middleware/kioskDevice';
import { broadcastToCircle, connectedDevices } from '../lib/broadcaster';
import { answeredFor, claimVoice, markAnswered, touched } from '../lib/tabletVoice';
import { logChange, type ChangeSource } from '../lib/changeLog';
import { applyIntakeStatus, fetchIntakeForUpdate } from '../lib/intakes';
import { loadDayBook, ROUTINE_CATEGORY, tickedAt } from '../lib/dayBook';
import { answerCheckin } from '../lib/dayWatch';
import { RESIDENT_SECTIONS } from '../lib/doctorVisits';
import { resolveTargets } from '../lib/escalation';
import { createNotification } from '../lib/notifications';
import { pick, pickLang } from '../lib/i18n';
import { isReply, loadPhoto, type TabletReply } from '../lib/tabletMessages';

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
            `UPDATE tasks SET is_completed = $1, completed_at = CASE WHEN $1 THEN COALESCE($5::timestamp, CURRENT_TIMESTAMP::timestamp) END, completed_by = NULL
             WHERE id = $2 AND circle_id = $3 AND category = $4 RETURNING title`,
            [done, id, req.circleId, ROUTINE_CATEGORY, tickedAt(req.body.ticked_at)]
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

// ── Signs of life ──
// The screen was touched. Sent at most every half hour, it feeds the quiet-day checks.
router.post('/alive', kioskOrMember(), requireDevice, async (req: KioskRequest, res: Response) => {
    try {
        // On a shared tablet a touch may be the other person's. It must not hide that one of them is unwell.
        if (req.kioskDevice!.people.length > 1) return res.json({ success: true });
        await query(`INSERT INTO presence_signals (circle_id, source, kind, payload) VALUES ($1, 'tablet', 'touch', $2)`,
            [req.circleId, JSON.stringify({ device_id: req.kioskDevice!.id })]);
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'alive', error);
    }
});

// ── Several tablets in one home: which one speaks (lib/tabletVoice) ──
const QUESTION_RE = /^[\w:|.# -]{1,160}$/;
router.post('/voice/claim', kioskOrMember(), requireDevice, (req: KioskRequest, res: Response) => {
    const question = String(req.body?.question ?? '');
    if (!QUESTION_RE.test(question)) return res.status(400).json({ success: false, error: 'Invalid question' });
    const { id, people } = req.kioskDevice!;
    // His name is heard by the whole home, whichever person each tablet was paired for.
    const home = question === 'name' ? [...people].sort()[0] : req.circleId!;
    const others = [...new Set(people.flatMap(connectedDevices))];
    return res.json({ success: true, data: claimVoice(`${home}:${question}`, id, others, req.body?.last === true) });
});
router.post('/voice/touch', kioskOrMember(), requireDevice, (req: KioskRequest, res: Response) => { touched(req.kioskDevice!.id); return res.json({ success: true }); });
router.post('/voice/answered', kioskOrMember(), requireDevice, async (req: KioskRequest, res: Response) => {
    const question = String(req.body?.question ?? '');
    if (!QUESTION_RE.test(question)) return res.status(400).json({ success: false, error: 'Invalid question' });
    markAnswered(req.circleId!, question);
    await broadcastToCircle(req.circleId!, { type: 'update', entity: 'tablet_questions', action: 'updated' });
    return res.json({ success: true });
});
router.get('/voice/answered', kioskOrMember(), requireDevice, (req: KioskRequest, res: Response) => res.json({ success: true, data: req.kioskDevice!.people.flatMap((id) => answeredFor(id)) }));

router.post('/checkin', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const answer = req.body?.answer;
    if (answer !== 'fine' && answer !== 'not_good') return res.status(400).json({ success: false, error: 'Invalid answer' });
    try {
        const saved = await answerCheckin(req.circleId!, answer);
        return saved ? res.json({ success: true }) : res.status(404).json({ success: false, error: 'No open question' });
    } catch (error) {
        return fail(res, 'check-in', error);
    }
});

// ── The resident's say over what goes to the doctor ──
router.put('/visit/:id', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const { section, hidden } = req.body ?? {};
    if (!UUID_RE.test(String(req.params.id)) || !(RESIDENT_SECTIONS as unknown[]).includes(section) || typeof hidden !== 'boolean') return res.status(400).json({ success: false, error: 'Invalid request' });
    try {
        const { rows } = await query(
            `UPDATE doctor_visits SET held_back = CASE WHEN $4 THEN (held_back - $3::text) || to_jsonb($3::text) ELSE held_back - $3::text END,
                 status = 'draft', approved_by = NULL, approved_at = NULL
             WHERE id = $1 AND circle_id = $2 RETURNING clinician, (SELECT first_name FROM care_recipients r WHERE r.circle_id = $2) AS first_name`,
            [req.params.id, req.circleId, section, hidden]
        );
        if (!rows[0]) return res.status(404).json({ success: false, error: 'Visit not found' });
        for (const target of await resolveTargets(req.circleId!, [], ['admin', 'family'])) {
            await createNotification({
                userId: target.user_id, circleId: req.circleId, type: 'visit_changed', relatedId: String(req.params.id), url: `/doctor-visits?visit=${req.params.id}`, tag: `visit-${req.params.id}`,
                title: rows[0].clinician,
                message: `${rows[0].first_name ?? ''} ${pick(pickLang(target.language), {
                    fr: 'a changé ce qui peut être dit au médecin. Relisez le résumé.', en: 'changed what may be shared with the doctor. Please check the summary again.',
                    es: 'ha cambiado lo que se puede contar al médico. Revise el resumen.', de: 'hat geändert, was die Arztpraxis erfahren darf. Bitte prüfen Sie die Zusammenfassung.',
                })}`.trim(),
            });
        }
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'events', action: 'updated' });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'visit', error);
    }
});

// ── Messages and photos from the family ──
router.get('/messages/:id/photo', kioskOrMember(), allowDeviceOr(...READERS), async (req: KioskRequest, res: Response) => {
    try {
        const photo = UUID_RE.test(String(req.params.id)) ? await loadPhoto(req.circleId!, String(req.params.id)) : null;
        if (!photo) return res.status(404).json({ success: false, error: 'Photo not found' });
        return res.type(photo.type).setHeader('Cache-Control', 'private, max-age=86400').send(photo.bytes);
    } catch (error) {
        return fail(res, 'photo', error);
    }
});

const REPLY_TEXT: Record<TabletReply, Record<'fr' | 'en' | 'es' | 'de', string>> = {
    thanks: { fr: 'Merci !', en: 'Thank you!', es: '¡Gracias!', de: 'Danke!' },
    love: { fr: 'Je pense à toi.', en: 'Love to you.', es: 'Un abrazo.', de: 'Alles Liebe.' },
    call: { fr: 'Appelle-moi quand tu peux.', en: 'Please call me when you can.', es: 'Llámame cuando puedas.', de: 'Bitte ruf mich an, wenn du kannst.' },
};

router.post('/messages/:id/seen', kioskOrMember(), allowDeviceOr(...WRITERS), async (req: KioskRequest, res: Response) => {
    const id = String(req.params.id);
    const reply = req.body?.reply ?? null;
    if (!UUID_RE.test(id) || (reply !== null && !isReply(reply))) return res.status(400).json({ success: false, error: 'Invalid request' });
    try {
        const result = await query(
            `UPDATE tablet_messages m SET seen_at = COALESCE(m.seen_at, CURRENT_TIMESTAMP), reply = COALESCE($3, m.reply)
             WHERE m.id = $1 AND m.circle_id = $2
             RETURNING m.author_user_id, (SELECT language FROM users u WHERE u.id = m.author_user_id) AS language,
                       (SELECT first_name FROM care_recipients r WHERE r.circle_id = m.circle_id) AS first_name`,
            [id, req.circleId, reply]
        );
        const row = result.rows[0] as { author_user_id: string | null; language: string | null; first_name: string | null } | undefined;
        if (!row) return res.status(404).json({ success: false, error: 'Message not found' });
        if (reply && row.author_user_id) {
            const lang = pickLang(row.language);
            await createNotification({
                userId: row.author_user_id, circleId: req.circleId, type: 'tablet_reply', relatedId: id, url: '/messages', tag: `tablet-${id}`,
                title: row.first_name?.trim() || 'Kiosk', message: pick(lang, REPLY_TEXT[reply as TabletReply]),
            });
        }
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'tablet_messages', action: 'updated' });
        return res.json({ success: true });
    } catch (error) {
        return fail(res, 'message', error);
    }
});

export default router;
