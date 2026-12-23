import { Router, Response } from 'express';
import { query } from '../db';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, requireContentWriter, CircleRequest } from '../middleware/circle';
import { broadcastToCircle } from '../lib/broadcaster';
import { langFromRequest, t } from '../lib/i18n';
import { isMailConfigured, sendMail } from '../lib/mailer';
import { buildSummary, isSection, loadVisit, prepareVisits, reopen, type VisitRow } from '../lib/doctorVisits';
import logger from '../lib/logger';

/** Doctor visits, for administrators and family. Reading prepares; only a person approves and shares. */
const router = Router();
router.use(authMiddleware, circleMiddleware, requireContentWriter);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 500;
const MAX_MAIL = 60_000;

/** Runs a handler on a visit of this circle; answers 404 and 500 in one place. */
const withVisit = (work: (visit: VisitRow, req: CircleRequest, res: Response) => Promise<unknown>) => async (req: CircleRequest, res: Response) => {
    try {
        const visit = UUID_RE.test(String(req.params.id)) ? await loadVisit(req.circleId!, String(req.params.id)) : null;
        if (!visit) return res.status(404).json({ success: false, error: 'Visit not found' });
        return await work(visit, req, res);
    } catch (error) {
        console.error('Doctor visit error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
};
const summary = async (visit: VisitRow, req: CircleRequest, res: Response) =>
    res.json({ success: true, data: await buildSummary((await loadVisit(req.circleId!, visit.id))!) });
const changed = async (visit: VisitRow, req: CircleRequest, res: Response) => {
    if (visit.status === 'approved') await reopen(visit.id);
    // The resident's tablet shows the same questions.
    await broadcastToCircle(req.circleId!, { type: 'update', entity: 'events', action: 'updated' });
    return summary(visit, req, res);
};
const bad = (res: Response) => res.status(400).json({ success: false, error: 'Invalid request' });

router.get('/', async (req: CircleRequest, res: Response) => {
    try {
        await prepareVisits(req.circleId!);
        const [visits, doctors] = await Promise.all([
            query('SELECT id, clinician, visit_at, status, shared_at FROM doctor_visits WHERE circle_id = $1 ORDER BY visit_at DESC LIMIT 50', [req.circleId]),
            query(`SELECT id, name, email FROM contacts WHERE circle_id = $1 AND category IN ('doctor', 'nurse') AND email IS NOT NULL AND email <> '' ORDER BY name`, [req.circleId]),
        ]);
        res.json({ success: true, data: { visits: visits.rows, doctors: doctors.rows, can_email: isMailConfigured() } });
    } catch (error) {
        console.error('Doctor visits error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/:id', withVisit(summary));

router.put('/:id', withVisit(async (visit, req, res) => {
    const { since, hidden } = req.body ?? {};
    if (since !== undefined && (typeof since !== 'string' || !DATE_RE.test(since) || since > visit.visit_at.slice(0, 10))) return bad(res);
    if (hidden !== undefined && (!Array.isArray(hidden) || !hidden.every(isSection))) return bad(res);
    await query('UPDATE doctor_visits SET since = COALESCE($2, since), hidden = COALESCE($3::jsonb, hidden) WHERE id = $1',
        [visit.id, since ?? null, hidden ? JSON.stringify([...new Set(hidden)]) : null]);
    return changed(visit, req, res);
}));

router.post('/:id/items', withVisit(async (visit, req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, MAX_TEXT) : '';
    if (!text) return bad(res);
    await query(`INSERT INTO visit_items (circle_id, visit_id, kind, text, author_name) SELECT $4, $1, 'question', $2, LEFT(name, 100) FROM users WHERE id = $3`, [visit.id, text, req.userId, req.circleId]);
    return changed(visit, req, res);
}));

// Ticking a question at the visit does not undo the approval; taking one out does.
router.put('/:id/items/:item', withVisit(async (visit, req, res) => {
    if (typeof req.body?.done !== 'boolean' || !UUID_RE.test(String(req.params.item))) return bad(res);
    await query('UPDATE visit_items SET done = $3 WHERE id = $1 AND visit_id = $2', [req.params.item, visit.id, req.body.done]);
    return summary(visit, req, res);
}));
router.delete('/:id/items/:item', withVisit(async (visit, req, res) => {
    if (!UUID_RE.test(String(req.params.item))) return bad(res);
    await query('DELETE FROM visit_items WHERE id = $1 AND visit_id = $2', [req.params.item, visit.id]);
    return changed(visit, req, res);
}));

// Who agreed that these summaries may be shared: the resident, or who decides for them.
router.post('/:id/consent', withVisit(async (visit, req, res) => {
    const by = typeof req.body?.by === 'string' ? req.body.by.trim().slice(0, 100) : '';
    if (!by) return bad(res);
    await query('UPDATE care_recipients SET visit_consent_by = $2, visit_consent_at = CURRENT_TIMESTAMP WHERE circle_id = $1', [req.circleId, by]);
    return summary(visit, req, res);
}));

router.post('/:id/approve', withVisit(async (visit, req, res) => {
    const { rows } = await query('SELECT visit_consent_at FROM care_recipients WHERE circle_id = $1', [req.circleId]);
    if (!rows[0]?.visit_consent_at) return res.status(409).json({ success: false, error: t(langFromRequest(req), 'visits.consentFirst') });
    await query(`UPDATE doctor_visits SET status = 'approved', approved_by = $2, approved_at = CURRENT_TIMESTAMP WHERE id = $1`, [visit.id, req.userId]);
    return summary(visit, req, res);
}));

// The page sends the words exactly as approved on screen, to a clinician from the contacts only.
router.post('/:id/email', withVisit(async (visit, req, res) => {
    const lang = langFromRequest(req);
    const { contact_id: contactId, subject, text } = req.body ?? {};
    if (visit.status !== 'approved') return res.status(409).json({ success: false, error: t(lang, 'visits.approveFirst') });
    if (!isMailConfigured() || !UUID_RE.test(String(contactId)) || typeof subject !== 'string' || typeof text !== 'string' || !text.trim() || text.length > MAX_MAIL) return bad(res);
    const { rows } = await query(`SELECT email FROM contacts WHERE id = $1 AND circle_id = $2 AND category IN ('doctor', 'nurse') AND email IS NOT NULL AND email <> ''`, [contactId, req.circleId]);
    if (!rows[0]) return bad(res);
    try {
        await sendMail({ to: rows[0].email, subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 200), text });
    } catch (error) {
        logger.warn('visits.mail_failed', { error: error instanceof Error ? error.message : String(error) });
        return res.status(502).json({ success: false, error: t(lang, 'visits.mailFailed') });
    }
    await query('UPDATE doctor_visits SET shared_at = CURRENT_TIMESTAMP WHERE id = $1', [visit.id]);
    return summary(visit, req, res);
}));

export default router;
