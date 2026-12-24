import { Router, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { query, getClient } from '../db';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, requireContentWriter, JOURNAL_WRITER_ROLES, CARE_WORKER_ROLES, CircleRequest, CircleRole } from '../middleware/circle';
import { kioskOrMember, allowDeviceOr, requireDevice, kioskSender, KioskRequest, KioskDeviceKind } from '../middleware/kioskDevice';
import { broadcastToCircle } from '../lib/broadcaster';
import { createNotification } from '../lib/notifications';
import { applyIntakeStatus, fetchIntakeForUpdate, IntakeSource } from '../lib/intakes';
import { loadTodaySnapshot } from '../lib/todaySnapshot';
import { getPublicSettings } from '../lib/circleSettings';
import { loadCarePlan, filledSections } from '../lib/carePlan';
import { loadEmergencySheet } from '../lib/emergencySheet';
import { addReason, addWho, cleanReason, helpHow, helpStatus, sendHelp, sendSafe } from '../lib/helpSignal';
import { loadPeople, placeName } from '../lib/tabletPeople';
import { fetchImmichRandomPhoto } from '../services/integrations/immich';
import { checkIn, checkOut, addVisitNote, VISITOR_TYPES, VisitorType } from '../lib/visits';
import { VISITOR_TASK_ROLE, kioskTaskScope } from '../lib/taskRoles';
import { dayBookSettings, tickedAt } from '../lib/dayBook';
import { assertSafeIntegrationUrl, UnsafeUrlError } from '../utils/urlGuard';
import { langFromRequest, pickLang, textLang, type TextLang, type Lang } from '../lib/i18n';

// Kiosk routes: the wall tablet at the care recipient's home, and the same
// screen on the recipient's phone. Two ways in:
//  - a paired Kiosk device (X-Kiosk-Token): no caregiver session at all,
//    only the Kiosk screens are reachable;
//  - a circle member session (legacy, and for caregivers who open /kiosk).
// Pairing, PIN and device management need a member session (admin or family).
// Mounted on /api/kiosk by app.ts.
const router = Router();

// Le mode Kiosk montre des medicaments, des rendez-vous medicaux et la fiche
// urgence : la matrice de docs/SPEC.md en exclut le role neighbor. Un appareil
// appaire passe toujours, c'est l'ecran du proche lui-meme.
const HEALTH_READER_ROLES: CircleRole[] = ['admin', 'family', ...CARE_WORKER_ROLES, 'viewer'];
const HEALTH_WRITER_ROLES: CircleRole[] = ['admin', 'family', ...CARE_WORKER_ROLES];

type KioskStatusKind = 'ok' | 'hydration';

// Server-side strings: the kiosk writes journal entries and notifications on
// behalf of the care recipient, so the wording is resolved here (per user or
// device language, FR default like the rest of the app).
interface KioskStrings {
    okContent: string;
    hydrationContent: string;
}

const STRINGS: Record<TextLang, KioskStrings> = {
    fr: {
        okContent: 'Tout va bien (signal envoyé depuis le kiosk)',
        hydrationContent: "A bu de l'eau (signalé depuis le kiosk)",
    },
    en: {
        okContent: 'All is well (signal sent from the kiosk)',
        hydrationContent: 'Drank water (logged from the kiosk)',
    },
    es: {
        okContent: 'Todo va bien (señal enviada desde el modo Kiosco)',
        hydrationContent: 'Ha bebido agua (registrado desde el modo Kiosco)',
    },
    de: {
        okContent: "Alles in Ordnung (vom Kiosk gemeldet)",
        hydrationContent: "Wasser getrunken (am Kiosk erfasst)",
    },
};

// Journal entry type written for each kiosk button.
const KIND_TO_TYPE: Record<KioskStatusKind, string> = { ok: 'mood', hydration: 'note' };

const PIN_SETTINGS_KEY = 'kiosk_pin_hash';
const PAIRING_TTL_MINUTES = 15;
// Codes lisibles sur une tablette : pas de 0/O, 1/I pour eviter les confusions.
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PIN_RE = /^\d{4,8}$/;

const newPairingCode = (): string =>
    Array.from(crypto.randomBytes(6), (b) => PAIRING_ALPHABET[b % PAIRING_ALPHABET.length]).join('');

/** Langue de la personne devant l'ecran : reglage de l'appareil, sinon compte de l'aidant. */
async function screenLanguage(req: KioskRequest): Promise<Lang> {
    if (req.kioskDevice) return req.kioskDevice.settings?.language ? pickLang(req.kioskDevice.settings.language) : langFromRequest(req);
    const result = await query('SELECT language FROM users WHERE id = $1', [req.userId]);
    return pickLang(result.rows[0]?.language);
}

async function getPinHash(circleId: string): Promise<string | null> {
    const result = await query(`SELECT settings->>'${PIN_SETTINGS_KEY}' AS hash FROM care_circles WHERE id = $1`, [circleId]);
    return (result.rows[0]?.hash as string | null) ?? null;
}

/** Whom a call for help is for: the person the screen named, or everybody who uses it. */
const helpCircles = (req: KioskRequest): string[] => (req.headers['x-kiosk-person'] === undefined && req.kioskDevice ? req.kioskDevice.people : [req.circleId!]);

const publicDevice = (d: { id: string; name: string; kind: string; settings?: unknown }) => ({
    id: d.id, name: d.name, kind: d.kind, settings: d.settings ?? {},
});

// ============================================================
// Appairage (public, code a usage unique) et ecrans patient
// ============================================================

// POST /api/kiosk/pair : la tablette ou le telephone echange le code d'appairage
// contre son token d'appareil. Public, limite en debit dans app.ts.
router.post('/pair', async (req, res: Response) => {
    const client = await getClient();
    try {
        const raw = typeof req.body?.code === 'string' ? req.body.code : '';
        const code = raw.replace(/[\s-]/g, '').toUpperCase();
        if (!/^[A-Z0-9]{6,8}$/.test(code)) {
            return res.status(400).json({ success: false, error: 'PAIRING_CODE_INVALID' });
        }

        await client.query('BEGIN');
        const pairing = await client.query(
            `SELECT id, circle_id, kind, name, created_by FROM kiosk_pairings
             WHERE code = $1 AND consumed_at IS NULL AND expires_at > NOW()
             FOR UPDATE`,
            [code]
        );
        const row = pairing.rows[0] as { id: string; circle_id: string; kind: KioskDeviceKind; name: string; created_by: string | null } | undefined;
        if (!row) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'PAIRING_CODE_INVALID' });
        }

        const token = crypto.randomBytes(32).toString('hex');
        const device = await client.query(
            `INSERT INTO kiosk_devices (circle_id, token, name, kind, created_by, last_seen_at)
             VALUES ($1, $2, $3, $4, $5, NOW())
             RETURNING id, name, kind, settings`,
            [row.circle_id, token, row.name, row.kind, row.created_by]
        );
        await client.query('UPDATE kiosk_pairings SET consumed_at = NOW() WHERE id = $1', [row.id]);
        const recipient = await client.query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [row.circle_id]);
        await client.query('COMMIT');

        await broadcastToCircle(row.circle_id, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({
            success: true,
            data: {
                token,
                circle_id: row.circle_id,
                device: publicDevice(device.rows[0]),
                recipient_first_name: recipient.rows[0]?.first_name ?? null,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Kiosk pair error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// GET /api/kiosk/today : everything Kiosk mode shows, in one call.
router.get('/today', kioskOrMember(), allowDeviceOr(...HEALTH_READER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const circleId = req.circleId!;
        // The same snapshot feeds the "Ask me" companion (lib/todaySnapshot).
        const [snapshot, pinHash, settings, people] = await Promise.all([
            loadTodaySnapshot(circleId), getPinHash(req.kioskDevice?.circle_id ?? circleId), getPublicSettings(circleId), req.kioskDevice ? loadPeople(req.kioskDevice.people) : [],
        ]);
        res.json({
            success: true,
            data: {
                ...snapshot,
                // Caregiver settings and leaving the screen are protected by a PIN when one is set.
                pin_required: Boolean(pinHash),
                device: req.kioskDevice ? publicDevice(req.kioskDevice) : null,
                // More than one: a shared tablet. Each person's page is asked for with X-Kiosk-Person.
                people: people.map((p) => ({ id: p.circle_id, name: p.first_name })),
                // Systeme d'unites du cercle : la meteo de l'ecran s'affiche en °F ou en °C.
                unit_system: settings.unit_system,
            },
        });
    } catch (error) {
        console.error('Kiosk today error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/kiosk/help : how the last call for help stands (last hour), so that the tablet can say so.
router.get('/help', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const status = await helpStatus(helpCircles(req));
        res.json({ success: true, data: status && { told: status.told, reason: status.reason, seen_by: status.seen_by, who: status.who } });
    } catch (error) {
        console.error('Kiosk help status error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/status : the big buttons of the kiosk.
// 'ok'        -> journal entry of type 'mood' authored by the care recipient.
// 'help'      -> journal entry of type 'incident' + urgent notification to every
//                member of the circle (in-app + web push via createNotification).
// 'help_reason' -> what is wrong, added to that call and sent to the same people.
// 'help_who' -> on a shared tablet, which of the two needs help.
// 'hydration' -> journal entry of type 'note' (heat episode hydration check-in),
//                no notification.
// A patient device is accepted; a member session needs a journal-writer role.
router.post('/status', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        // Help and "I'm OK" have their own path, shared with Rex (lib/helpSignal).
        if (req.body?.kind === 'help' || req.body?.kind === 'safe') {
            const source = req.kioskDevice?.kind ?? 'kiosk';
            const [sender, lang] = await Promise.all([kioskSender(req), screenLanguage(req)]);
            if (req.body.kind === 'safe') return res.json({ success: true, data: { told: await sendSafe(helpCircles(req), source, sender, lang) } });
            const circles = helpCircles(req);
            const entry = await sendHelp({ circles, source, sender, lang, how: helpHow(req.body.how), place: placeName(req.kioskDevice?.name) });
            for (const id of circles) await broadcastToCircle(id, { type: 'update', entity: 'journal', action: 'created' });
            return res.json({ success: true, data: { ...entry, told: entry.data?.told ?? [], photos: [] } });
        }
        if (req.body?.kind === 'help_reason') {
            const reason = cleanReason(req.body.reason);
            if (!reason) return res.status(400).json({ success: false, error: 'Invalid reason' });
            // What the tablet shows is what the family got.
            if (!(await addReason(helpCircles(req), reason, req.body.voice === true, await screenLanguage(req)))) return res.status(404).json({ success: false, error: 'No recent call for help' });
            return res.json({ success: true, data: { reason } });
        }
        if (req.body?.kind === 'help_who') {
            const people = req.kioskDevice?.people ?? [];
            const person = String(req.body.person ?? '');
            if (!people.includes(person)) return res.status(400).json({ success: false, error: 'Invalid person' });
            const who = await addWho(people, person, await screenLanguage(req));
            return who ? res.json({ success: true, data: { who } }) : res.status(404).json({ success: false, error: 'No recent call for help' });
        }
        const kind = req.body?.kind as KioskStatusKind;
        if (kind !== 'ok' && kind !== 'hydration') {
            return res.status(400).json({ success: false, error: 'Invalid kind' });
        }

        const [recipientResult, sessionLang] = await Promise.all([
            query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [req.circleId]),
            screenLanguage(req),
        ]);

        const firstName: string = recipientResult.rows[0]?.first_name?.trim() || 'Kiosk';
        const sessionStrings = STRINGS[textLang(sessionLang)];

        const content = kind === 'hydration' ? sessionStrings.hydrationContent : sessionStrings.okContent;

        const entryResult = await query(
            `INSERT INTO journal_entries (circle_id, author_name, type, content, data)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [
                req.circleId,
                firstName,
                KIND_TO_TYPE[kind],
                content,
                JSON.stringify({ source: req.kioskDevice?.kind ?? 'kiosk', kind, ...(await kioskSender(req)) }),
            ]
        );
        const entry = entryResult.rows[0];

        // "Tout va bien" is a sign of life: it feeds the passive watch (presence
        // rules) exactly like a Home Assistant sensor would.
        if (kind === 'ok') {
            await query(
                `INSERT INTO presence_signals (circle_id, source, kind, payload) VALUES ($1, 'kiosk', 'other', $2)`,
                [req.circleId, JSON.stringify({ kind: 'ok', device_id: req.kioskDevice?.id ?? null })]
            );
        }

        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'journal', action: 'created' });

        res.json({ success: true, data: { ...entry, photos: [] } });
    } catch (error) {
        console.error('Kiosk status error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/intakes/confirm : "I've taken all of these" on the kiosk (or
// the patient phone). Body { intake_ids: string[], source?: 'kiosk' | 'phone' }.
// Every pending intake of the list is marked taken, attributed to the care
// recipient by name, with the confirmation source kept for the audit trail.
router.post('/intakes/confirm', kioskOrMember(), allowDeviceOr(...HEALTH_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    const ids = Array.isArray(req.body?.intake_ids)
        ? (req.body.intake_ids as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 50)
        : [];
    if (ids.length === 0) {
        return res.status(400).json({ success: false, error: 'intake_ids required' });
    }
    const source: IntakeSource = req.kioskDevice
        ? req.kioskDevice.kind
        : (req.body?.source === 'phone' ? 'phone' : 'kiosk');

    const client = await getClient();
    try {
        await client.query('BEGIN');
        const recipientResult = await client.query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [req.circleId]);
        // The name on the row is a claim (recipient or visitor); who sent it goes beside it.
        const sender = await kioskSender(req);
        let authorName = (recipientResult.rows[0]?.first_name as string | undefined) || 'Kiosk';
        // A visiting professional (checked in on the screen) confirms in their own name.
        if (typeof req.body?.visit_id === 'string') {
            const visit = await client.query(
                `SELECT visitor_name FROM visits WHERE id = $1 AND circle_id = $2 AND checked_out_at IS NULL`,
                [req.body.visit_id, req.circleId]
            );
            if (visit.rows[0]?.visitor_name) authorName = visit.rows[0].visitor_name as string;
        }

        const madeAt = tickedAt(req.body?.ticked_at);
        const confirmed: unknown[] = [];
        for (const id of ids) {
            const intake = await fetchIntakeForUpdate(client, id, req.circleId!);
            if (!intake) continue;
            const current = await client.query('SELECT status FROM medication_intakes WHERE id = $1', [id]);
            if (current.rows[0]?.status === 'taken') continue;
            confirmed.push(await applyIntakeStatus(client, intake, 'taken', { name: authorName, sender }, source));
            // Ticked without internet: keep the real time, not the time it was sent.
            if (madeAt) await client.query('UPDATE medication_intakes SET confirmed_at = $2 WHERE id = $1', [id, madeAt]);
        }
        await client.query('COMMIT');

        if (confirmed.length > 0) {
            await broadcastToCircle(req.circleId!, { type: 'update', entity: 'intakes', action: 'updated' });
            await broadcastToCircle(req.circleId!, { type: 'update', entity: 'journal', action: 'updated' });
        }
        res.json({ success: true, data: { confirmed: confirmed.length } });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Kiosk confirm intakes error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// ============================================================
// Visiteurs : "quelqu'un est la" depuis le mode Kiosk
// ============================================================

// POST /api/kiosk/visits/check-in { visitor_type, visitor_name, member_id? }
router.post('/visits/check-in', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const visitorType = req.body?.visitor_type as VisitorType;
        const visitorName = typeof req.body?.visitor_name === 'string' ? req.body.visitor_name.trim().slice(0, 100) : '';
        if (!VISITOR_TYPES.includes(visitorType) || !visitorName) {
            return res.status(400).json({ success: false, error: 'visitor_type and visitor_name required' });
        }
        let memberId: string | null = null;
        if (typeof req.body?.member_id === 'string') {
            const member = await query('SELECT id FROM circle_members WHERE id = $1 AND circle_id = $2', [req.body.member_id, req.circleId]);
            memberId = member.rows[0]?.id ?? null;
        }
        const visit = await checkIn({
            circleId: req.circleId!,
            visitorType,
            visitorName,
            memberId,
            sender: await kioskSender(req),
            lang: await screenLanguage(req),
        });
        res.json({ success: true, data: visit });
    } catch (error) {
        console.error('Kiosk visit check-in error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/visits/:id/check-out
router.post('/visits/:id/check-out', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const visit = await checkOut(req.circleId!, req.params.id, await screenLanguage(req));
        if (!visit) return res.status(404).json({ success: false, error: 'Not found' });
        res.json({ success: true, data: visit });
    } catch (error) {
        console.error('Kiosk visit check-out error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/visits/:id/note { content } : note de passage d'un professionnel (visite en cours, sinon 404)
router.post('/visits/:id/note', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 2000) : '';
        if (!content) return res.status(400).json({ success: false, error: 'content required' });
        const visit = await addVisitNote(req.circleId!, req.params.id, content, await kioskSender(req));
        if (!visit) return res.status(404).json({ success: false, error: 'Not found' });
        res.json({ success: true, data: visit });
    } catch (error) {
        console.error('Kiosk visit note error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Taches du role du visiteur (infirmier, aide, famille : lib/taskRoles),
// lisibles et cochables pendant sa visite seulement.
const activeVisitTaskRole = async (circleId: string, visitId: string) => {
    const result = await query(
        'SELECT visitor_type FROM visits WHERE id = $1 AND circle_id = $2 AND checked_out_at IS NULL',
        [visitId, circleId]
    );
    const row = result.rows[0] as { visitor_type: VisitorType } | undefined;
    return row ? { role: VISITOR_TASK_ROLE[row.visitor_type] ?? null } : null;
};

// GET /api/kiosk/visits/:id/tasks : open tasks given to the visitor's role
router.get('/visits/:id/tasks', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const visit = await activeVisitTaskRole(req.circleId!, req.params.id);
        if (!visit) return res.status(404).json({ success: false, error: 'Not found' });
        if (!visit.role) return res.json({ success: true, data: [] });
        const scope = kioskTaskScope(req, 3);
        const result = await query(
            `SELECT id, title, description, due_date, priority FROM tasks
             WHERE circle_id = $1 AND assigned_role = $2 AND is_completed = false AND ${scope.sql}
             ORDER BY due_date ASC NULLS LAST, created_at DESC`,
            [req.circleId, visit.role, ...scope.params]
        );
        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('Kiosk visit tasks error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/visits/:id/tasks/:taskId/complete : the visitor ticks one of their role's tasks
router.post('/visits/:id/tasks/:taskId/complete', kioskOrMember(), allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const visit = await activeVisitTaskRole(req.circleId!, req.params.id);
        if (!visit?.role) return res.status(404).json({ success: false, error: 'Not found' });
        const scope = kioskTaskScope(req, 5);
        // completed_by: the signed-in member only. The member picked at check-in is
        // unverified, so a paired screen (no account) leaves it empty.
        const result = await query(
            `UPDATE tasks SET is_completed = true, completed_at = NOW(), completed_by = $4
             WHERE id = $1 AND circle_id = $2 AND assigned_role = $3 AND is_completed = false AND ${scope.sql}
             RETURNING id`,
            [req.params.taskId, req.circleId, visit.role, req.userId ?? null, ...scope.params]
        );
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Not found' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'tasks', action: 'updated' });
        res.json({ success: true, data: { id: result.rows[0].id } });
    } catch (error) {
        console.error('Kiosk complete task error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/kiosk/photo : a random family photo from the circle's Immich (the
// API key never reaches the device). Same proxy as /api/integrations/immich/photo,
// exposed here so a patient device can use it without a caregiver session.
router.get('/photo', kioskOrMember(), async (req: KioskRequest, res: Response) => {
    try {
        const result = await query(
            `SELECT base_url, encrypted_credentials FROM integrations WHERE circle_id = $1 AND type = 'immich'`,
            [req.circleId]
        );
        const integ = result.rows[0] as { base_url: string; encrypted_credentials: string | null } | undefined;
        if (!integ || !integ.encrypted_credentials) {
            return res.status(404).json({ success: false, error: 'IMMICH_NOT_CONFIGURED' });
        }
        await assertSafeIntegrationUrl(integ.base_url);
        const photo = await fetchImmichRandomPhoto(integ.base_url, integ.encrypted_credentials);
        res.set('Content-Type', photo.contentType);
        res.set('Cache-Control', 'no-store');
        res.send(photo.buffer);
    } catch (e) {
        if (e instanceof UnsafeUrlError) {
            return res.status(400).json({ success: false, error: 'URL_BLOCKED' });
        }
        res.status(502).json({ success: false, error: 'IMMICH_UNAVAILABLE' });
    }
});

// POST /api/kiosk/pin/verify : the caregiver PIN that protects settings and
// leaving the screen. { pin } -> { ok, configured }. Rate limited in app.ts.
router.post('/pin/verify', kioskOrMember(), async (req: KioskRequest, res: Response) => {
    try {
        const hash = await getPinHash(req.kioskDevice?.circle_id ?? req.circleId!);
        if (!hash) {
            return res.json({ success: true, data: { ok: true, configured: false } });
        }
        const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
        const ok = PIN_RE.test(pin) && (await bcrypt.compare(pin, hash));
        res.json({ success: true, data: { ok, configured: true } });
    } catch (error) {
        console.error('Kiosk pin verify error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ============================================================
// The device itself (token only)
// ============================================================

router.get('/device', kioskOrMember(), requireDevice, (req: KioskRequest, res: Response) => {
    res.json({ success: true, data: publicDevice(req.kioskDevice!) });
});

// PUT /api/kiosk/device/settings : display settings kept server-side so a
// device keeps them after a reinstall. Allowlisted keys only.
router.put('/device/settings', kioskOrMember(), requireDevice, async (req: KioskRequest, res: Response) => {
    try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        if ('location' in body) {
            const loc = body.location as { name?: unknown; lat?: unknown; lon?: unknown } | null;
            patch.location = loc && typeof loc.name === 'string' && typeof loc.lat === 'number' && typeof loc.lon === 'number'
                ? { name: loc.name.slice(0, 100), lat: loc.lat, lon: loc.lon }
                : null;
        }
        Object.assign(patch, dayBookSettings(body));
        if ('photoBackground' in body) patch.photoBackground = body.photoBackground === true;
        // Une tablette reglee en espagnol restait en francais : toute langue de l'interface est gardee.
        if ('language' in body) patch.language = pickLang(body.language);
        if ('fontScale' in body) {
            const scale = Number(body.fontScale);
            patch.fontScale = Number.isFinite(scale) ? Math.min(1.5, Math.max(0.9, scale)) : 1;
        }
        const result = await query(
            `UPDATE kiosk_devices SET settings = COALESCE(settings, '{}'::jsonb) || $2::jsonb
             WHERE id = $1 AND revoked_at IS NULL
             RETURNING id, name, kind, settings`,
            [req.kioskDevice!.id, JSON.stringify(patch)]
        );
        res.json({ success: true, data: publicDevice(result.rows[0]) });
    } catch (error) {
        console.error('Kiosk device settings error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/device/unpair : the device forgets itself (after the PIN).
router.post('/device/unpair', kioskOrMember(), requireDevice, async (req: KioskRequest, res: Response) => {
    try {
        await query('UPDATE kiosk_devices SET revoked_at = NOW() WHERE id = $1', [req.kioskDevice!.id]);
        for (const id of req.kioskDevice!.people) await broadcastToCircle(id, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: {} });
    } catch (error) {
        console.error('Kiosk unpair error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ============================================================
// Management by the circle (member session, admin or family)
// ============================================================

const manage = [authMiddleware, circleMiddleware, requireContentWriter];

// GET /api/kiosk/devices : paired devices and whether a PIN is set.
router.get('/devices', ...manage, async (req: CircleRequest, res: Response) => {
    try {
        const [devices, pinHash] = await Promise.all([
            query(
                `SELECT d.id, d.name, d.kind, d.last_seen_at, d.created_at, d.circle_id = $1 AS own,
                     (SELECT COALESCE(json_agg(json_build_object('id', c.circle_id, 'name', r.first_name) ORDER BY c.at NULLS FIRST), '[]'::json)
                      FROM (SELECT d.circle_id, NULL::timestamp AS at UNION ALL SELECT p.circle_id, p.added_at FROM kiosk_device_people p WHERE p.device_id = d.id) c
                      LEFT JOIN care_recipients r ON r.circle_id = c.circle_id) AS people
                 FROM kiosk_devices d
                 WHERE d.revoked_at IS NULL AND (d.circle_id = $1 OR EXISTS (SELECT 1 FROM kiosk_device_people p WHERE p.device_id = d.id AND p.circle_id = $1))
                 ORDER BY d.created_at`,
                [req.circleId]
            ),
            getPinHash(req.circleId!),
        ]);
        res.json({ success: true, data: { devices: devices.rows, pin_configured: Boolean(pinHash) } });
    } catch (error) {
        console.error('Kiosk devices error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/kiosk/devices/pairing : a one-time code (15 min) to type on the device.
router.post('/devices/pairing', ...manage, async (req: CircleRequest, res: Response) => {
    try {
        const kind: KioskDeviceKind = req.body?.kind === 'phone' ? 'phone' : 'kiosk';
        const rawName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
        const name = rawName || (kind === 'phone' ? 'Telephone' : 'Tablette');

        // Retry on the (unlikely) code collision.
        let code = newPairingCode();
        for (let attempt = 0; attempt < 3; attempt++) {
            const exists = await query('SELECT 1 FROM kiosk_pairings WHERE code = $1', [code]);
            if (exists.rows.length === 0) break;
            code = newPairingCode();
        }
        const result = await query(
            `INSERT INTO kiosk_pairings (circle_id, code, kind, name, created_by, expires_at)
             VALUES ($1, $2, $3, $4, $5, NOW() + ($6 || ' minutes')::interval)
             RETURNING code, kind, name, expires_at`,
            [req.circleId, code, kind, name, req.userId, String(PAIRING_TTL_MINUTES)]
        );
        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        console.error('Kiosk pairing error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// PUT /api/kiosk/devices/:id/people { person: circle id | null } : a tablet for a couple.
// Whoever adds the other person must manage both circles: the tablet then shows both.
const CIRCLE_ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
router.put('/devices/:id/people', ...manage, async (req: CircleRequest, res: Response) => {
    const person: unknown = req.body?.person ?? null;
    if (!CIRCLE_ID_RE.test(String(req.params.id)) || (person !== null && (typeof person !== 'string' || !CIRCLE_ID_RE.test(person) || person === req.circleId))) {
        return res.status(400).json({ success: false, error: 'Invalid request' });
    }
    const client = await getClient();
    try {
        await client.query('BEGIN');
        const device = await client.query(`SELECT id FROM kiosk_devices WHERE id = $1 AND circle_id = $2 AND kind = 'kiosk' AND revoked_at IS NULL FOR UPDATE`, [req.params.id, req.circleId]);
        if (!device.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Not found' });
        }
        if (person !== null) {
            const role = await client.query(`SELECT 1 FROM circle_members WHERE circle_id = $1 AND user_id = $2 AND role IN ('admin', 'family')`, [person, req.userId]);
            if (!role.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, error: 'You must manage both circles' });
            }
        }
        // One other person at most: a couple.
        const before = await client.query('DELETE FROM kiosk_device_people WHERE device_id = $1 RETURNING circle_id', [req.params.id]);
        if (person !== null) await client.query('INSERT INTO kiosk_device_people (device_id, circle_id, added_by) VALUES ($1, $2, $3)', [req.params.id, person, req.userId]);
        await client.query('COMMIT');
        const told = new Set<string>([req.circleId!, ...(person ? [person as string] : []), ...(before.rows as { circle_id: string }[]).map((x) => x.circle_id)]);
        for (const id of told) await broadcastToCircle(id, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: {} });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        console.error('Kiosk people error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// DELETE /api/kiosk/devices/:id : revoke a device (its token stops working at once).
router.delete('/devices/:id', ...manage, async (req: CircleRequest, res: Response) => {
    try {
        const result = await query(
            `UPDATE kiosk_devices SET revoked_at = NOW()
             WHERE id = $1 AND circle_id = $2 AND revoked_at IS NULL
             RETURNING id`,
            [req.params.id, req.circleId]
        );
        if (result.rows.length === 0) {
            // Paired for the other person: it only stops showing this one.
            const shared = await query('DELETE FROM kiosk_device_people WHERE device_id = $1 AND circle_id = $2 RETURNING device_id', [req.params.id, req.circleId]);
            if (shared.rows.length === 0) return res.status(404).json({ success: false, error: 'Not found' });
            await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        }
        res.json({ success: true, data: {} });
    } catch (error) {
        console.error('Kiosk revoke error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// PUT /api/kiosk/pin : set or replace the caregiver PIN (4 to 8 digits), stored
// hashed in the circle settings. DELETE removes it.
router.put('/pin', ...manage, async (req: CircleRequest, res: Response) => {
    try {
        const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
        if (!PIN_RE.test(pin)) {
            return res.status(400).json({ success: false, error: 'PIN_INVALID' });
        }
        const hash = await bcrypt.hash(pin, 10);
        await query(
            `UPDATE care_circles
             SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{${PIN_SETTINGS_KEY}}', to_jsonb($2::text))
             WHERE id = $1`,
            [req.circleId, hash]
        );
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: { pin_configured: true } });
    } catch (error) {
        console.error('Kiosk pin set error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.delete('/pin', ...manage, async (req: CircleRequest, res: Response) => {
    try {
        await query(
            `UPDATE care_circles SET settings = COALESCE(settings, '{}'::jsonb) - '${PIN_SETTINGS_KEY}' WHERE id = $1`,
            [req.circleId]
        );
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: { pin_configured: false } });
    } catch (error) {
        console.error('Kiosk pin clear error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/kiosk/care-plan : the family's care instructions (non-empty
// sections only), shown to a professional visitor during a visit.
router.get('/care-plan', kioskOrMember(), allowDeviceOr(...HEALTH_READER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        const plan = await loadCarePlan(req.circleId!);
        res.json({ success: true, data: { sections: filledSections(plan.sections), updated_at: plan.updated_at } });
    } catch (error) {
        console.error('Kiosk care plan error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/kiosk/emergency : the emergency sheet, readable from the patient
// screen. A responder arriving at the home reads it on the spot, or scans the
// QR the screen shows to take it along. Same data as the fridge QR, and the
// device sees nothing more than what that printed sheet already carries.
router.get('/emergency', kioskOrMember(), allowDeviceOr(...HEALTH_READER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        res.json({ success: true, data: await loadEmergencySheet(req.circleId!) });
    } catch (error) {
        console.error('Kiosk emergency sheet error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
