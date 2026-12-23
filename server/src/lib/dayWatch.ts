import cron from 'node-cron';
import { query } from '../db';
import { broadcastToCircle } from './broadcaster';
import { resolveTargets } from './escalation';
import { pick, pickLang, type Lang, type TextLang } from './i18n';
import logger from './logger';
import { getAppUrl, isMailConfigured, sendMail } from './mailer';
import { createNotification } from './notifications';
import { formatClockIn } from './clock';

/**
 * Three quiet watches over the resident's day, all off until an administrator turns them on:
 *  - a routine item with a time that is still not ticked tells the family, once a day;
 *  - a morning with no touch and no tick asks "Are you all right?" on the tablet, and
 *    tells the family when nobody answers;
 *  - a tablet the server has not heard from tells the family, and again when it is back.
 * Doses have their own rules (lib/escalation).
 */
export interface WatchSettings {
    routine_alerts: boolean;
    routine_minutes: number;
    checkin: boolean;
    checkin_time: string;
    answer_minutes: number;
    tablet_alerts: boolean;
    email: boolean;
    member_ids: string[];
    away_from: string | null;
    away_to: string | null;
}
export const DEFAULT_WATCH: WatchSettings = {
    routine_alerts: false, routine_minutes: 60, checkin: false, checkin_time: '10:00', answer_minutes: 15,
    tablet_alerts: false, email: false, member_ids: [], away_from: null, away_to: null,
};
/** The morning starts at five: somebody up at one in the night is not "up and about" today. */
const DAY_STARTS_HOUR = 5;
/** A server started in the evening must not ask about the morning. */
const ASK_WITHIN_MINUTES = 180;
const MAX_TARGETS = 5;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:\d{2})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keeps the known, valid settings. null when one of them is wrong: nothing is saved halfway. */
export function cleanWatch(body: Record<string, unknown>): Partial<WatchSettings> | null {
    const patch: Partial<WatchSettings> = {};
    for (const key of ['routine_alerts', 'checkin', 'tablet_alerts', 'email'] as const) {
        if (key in body) { if (typeof body[key] !== 'boolean') return null; patch[key] = body[key]; }
    }
    for (const key of ['routine_minutes', 'answer_minutes'] as const) {
        if (!(key in body)) continue;
        const n = body[key];
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 5 || n > 600) return null;
        patch[key] = n;
    }
    if ('checkin_time' in body) {
        if (typeof body.checkin_time !== 'string' || !TIME_RE.test(body.checkin_time)) return null;
        patch.checkin_time = body.checkin_time.slice(0, 5);
    }
    if ('member_ids' in body) {
        if (!Array.isArray(body.member_ids)) return null;
        patch.member_ids = body.member_ids.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)).slice(0, MAX_TARGETS);
    }
    for (const key of ['away_from', 'away_to'] as const) {
        if (!(key in body)) continue;
        const value = body[key] === '' ? null : body[key];
        if (value !== null && (typeof value !== 'string' || !DATE_RE.test(value))) return null;
        patch[key] = value;
    }
    return patch;
}

/** Away covers whole days, both ends included. One date alone means from then on, or until then. */
export const isAway = (from: string | null, to: string | null, today: string): boolean =>
    Boolean(from || to) && (!from || from <= today) && (!to || today <= to);

/** Minutes after midnight when a routine item becomes a missed one. Late evening items are told before the day ends. */
export const missedAt = (time: string, minutes: number): number =>
    Math.min(Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes, 23 * 60 + 55);

export async function loadWatch(circleId: string): Promise<WatchSettings> {
    const { rows } = await query(
        `SELECT routine_alerts, routine_minutes, checkin, to_char(checkin_time, 'HH24:MI') AS checkin_time, answer_minutes, tablet_alerts, email, member_ids, away_from, away_to
         FROM day_watch WHERE circle_id = $1`, [circleId]
    );
    return { ...DEFAULT_WATCH, ...(rows[0] as Partial<WatchSettings> | undefined) };
}

export async function saveWatch(circleId: string, patch: Partial<WatchSettings>): Promise<WatchSettings> {
    const next = { ...(await loadWatch(circleId)), ...patch };
    await query(
        `INSERT INTO day_watch (circle_id, routine_alerts, routine_minutes, checkin, checkin_time, answer_minutes, email, member_ids, away_from, away_to, tablet_alerts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
         ON CONFLICT (circle_id) DO UPDATE SET routine_alerts = EXCLUDED.routine_alerts, routine_minutes = EXCLUDED.routine_minutes,
             checkin = EXCLUDED.checkin, checkin_time = EXCLUDED.checkin_time, answer_minutes = EXCLUDED.answer_minutes, email = EXCLUDED.email,
             member_ids = EXCLUDED.member_ids, away_from = EXCLUDED.away_from, away_to = EXCLUDED.away_to, tablet_alerts = EXCLUDED.tablet_alerts, updated_at = CURRENT_TIMESTAMP`,
        [circleId, next.routine_alerts, next.routine_minutes, next.checkin, next.checkin_time, next.answer_minutes, next.email,
            JSON.stringify(next.member_ids), next.away_from, next.away_to, next.tablet_alerts]
    );
    return next;
}

type Text = (lang: Lang) => { title: string; message: string };

/** In the app and on the phone; by e-mail too when asked for and the server can send. */
async function tell(circleId: string, settings: Pick<WatchSettings, 'member_ids' | 'email'>, type: string, url: string, text: Text): Promise<number> {
    const targets = (await resolveTargets(circleId, settings.member_ids, ['admin', 'family'])).slice(0, settings.member_ids.length ? MAX_TARGETS : undefined);
    for (const target of targets) {
        const { title, message } = text(pickLang(target.language));
        await createNotification({ userId: target.user_id, circleId, title, message, type, url, tag: `${type}-${circleId}` });
        if (!settings.email || !isMailConfigured()) continue;
        try {
            const { rows } = await query('SELECT email FROM users WHERE id = $1', [target.user_id]);
            if (rows[0]?.email) await sendMail({ to: rows[0].email, subject: title, text: `${message}\n\n${getAppUrl()}${url}` });
        } catch (error) {
            logger.warn('day_watch.mail_failed', { error: error instanceof Error ? error.message : String(error) });
        }
    }
    return targets.length;
}

const at = (name: string | null, forms: Record<TextLang, (n: string) => string>, bare: Record<TextLang, string>, lang: Lang): string =>
    name?.trim() ? pick(lang, forms)(name.trim()) : pick(lang, bare);

interface WatchRow extends WatchSettings { circle_id: string; first_name: string | null }

async function watchRoutine(row: WatchRow, now: Date, due: (circleId: string, now: Date) => Promise<{ id: string; title: string; time: string }[]>): Promise<void> {
    const minutes = now.getHours() * 60 + now.getMinutes();
    const missed = (await due(row.circle_id, now)).filter((item) => minutes >= missedAt(item.time, row.routine_minutes));
    if (missed.length === 0) return;
    await query('UPDATE tasks SET alerted_on = CURRENT_DATE WHERE id = ANY($1::uuid[])', [missed.map((m) => m.id)]);
    await tell(row.circle_id, row, 'routine_missed', '/tasks', (lang) => {
        const list = missed.map((m) => `${m.title} (${formatClockIn(lang, m.time)})`).join(', ');
        return {
            title: at(row.first_name, {
                fr: (n) => `Pas encore coché chez ${n}`, en: (n) => `Not ticked yet at ${n}'s`, es: (n) => `Aún sin marcar en casa de ${n}`, de: (n) => `Noch nicht abgehakt bei ${n}`,
            }, { fr: 'Pas encore coché', en: 'Not ticked yet', es: 'Aún sin marcar', de: 'Noch nicht abgehakt' }, lang),
            message: pick(lang, {
                fr: `${list}. C'est peut-être fait sans avoir été coché.`,
                en: `${list}. It may have been done without being ticked.`,
                es: `${list}. Puede que esté hecho sin haberse marcado.`,
                de: `${list}. Es kann auch erledigt sein, ohne abgehakt worden zu sein.`,
            }),
        };
    });
}

const activeSince = async (circleId: string, since: Date): Promise<boolean> =>
    (await query('SELECT 1 FROM presence_signals WHERE circle_id = $1 AND occurred_at >= $2 LIMIT 1', [circleId, since])).rows.length > 0;

async function watchMorning(row: WatchRow, now: Date): Promise<void> {
    const minutes = now.getHours() * 60 + now.getMinutes();
    const ask = Number(row.checkin_time.slice(0, 2)) * 60 + Number(row.checkin_time.slice(3, 5));
    const { rows } = await query('SELECT id, asked_at, answered_at, alerted_at FROM checkins WHERE circle_id = $1 AND day = CURRENT_DATE', [row.circle_id]);
    const open = rows[0] as { id: string; asked_at: string; answered_at: string | null; alerted_at: string | null } | undefined;
    if (!open) {
        if (minutes < ask || minutes > ask + ASK_WITHIN_MINUTES) return;
        const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), DAY_STARTS_HOUR);
        if (await activeSince(row.circle_id, morning)) return;
        await query('INSERT INTO checkins (circle_id) VALUES ($1) ON CONFLICT DO NOTHING', [row.circle_id]);
        await broadcastToCircle(row.circle_id, { type: 'update', entity: 'presence', action: 'created' });
        return;
    }
    const asked = new Date(open.asked_at);
    if (open.answered_at || open.alerted_at || now.getTime() - asked.getTime() < row.answer_minutes * 60_000) return;
    // Touching the tablet is an answer too.
    if (await activeSince(row.circle_id, asked)) {
        await query('UPDATE checkins SET answered_at = CURRENT_TIMESTAMP WHERE id = $1', [open.id]);
        return;
    }
    await query('UPDATE checkins SET alerted_at = CURRENT_TIMESTAMP WHERE id = $1', [open.id]);
    await tell(row.circle_id, row, 'checkin_no_answer', '/', (lang) => ({
        title: at(row.first_name, {
            fr: (n) => `${n} n'a pas répondu`, en: (n) => `No answer from ${n}`, es: (n) => `${n} no ha respondido`, de: (n) => `Keine Antwort von ${n}`,
        }, { fr: 'Pas de réponse', en: 'No answer', es: 'Sin respuesta', de: 'Keine Antwort' }, lang),
        message: pick(lang, {
            fr: "La tablette a demandé « Est-ce que tout va bien ? » et personne n'a répondu. Appelez pour vérifier. La tablette est peut-être éteinte ou hors ligne.",
            en: 'The tablet asked "Are you all right?" and nobody answered. Please call to check. The tablet may be off or offline.',
            es: 'La tableta ha preguntado «¿Está bien?» y nadie ha respondido. Llame para comprobarlo. Puede que la tableta esté apagada o sin conexión.',
            de: 'Das Tablet hat gefragt «Geht es Ihnen gut?» und niemand hat geantwortet. Bitte rufen Sie an. Vielleicht ist das Tablet aus oder offline.',
        }),
    }));
}

const OUT_OF_REACH_MINUTES = 30;
/** Just started, the server has heard from nobody yet: that is not the tablets' fault. */
const SETTLE_SECONDS = 10 * 60;

/** The tablet's own quiet hours, as on its screen (client/src/lib/dayBook, isQuiet). Nobody is woken about a tablet. */
export function inQuietHours(now: Date, settings: { quietStart?: unknown; quietEnd?: unknown } | null): boolean {
    const minutes = (value: unknown, usual: string): number => {
        const time = typeof value === 'string' && TIME_RE.test(value) ? value : usual;
        return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    };
    const from = minutes(settings?.quietStart, '21:00'), to = minutes(settings?.quietEnd, '07:00');
    const at = now.getHours() * 60 + now.getMinutes();
    return from <= to ? at >= from && at < to : at >= from || at < to;
}

async function watchTablets(row: WatchRow, now: Date, uptime: number): Promise<void> {
    if (uptime < SETTLE_SECONDS) return;
    const { rows } = await query(
        `SELECT id, name, settings, offline_alerted_at IS NOT NULL AS told,
                last_seen_at < CURRENT_TIMESTAMP::timestamp - make_interval(mins => $2) AS away
         FROM kiosk_devices WHERE circle_id = $1 AND kind = 'kiosk' AND revoked_at IS NULL AND last_seen_at IS NOT NULL`,
        [row.circle_id, OUT_OF_REACH_MINUTES]
    );
    for (const tablet of rows as { id: string; name: string; settings: Record<string, unknown> | null; told: boolean; away: boolean }[]) {
        if (tablet.away === tablet.told || inQuietHours(now, tablet.settings)) continue;
        await query('UPDATE kiosk_devices SET offline_alerted_at = CASE WHEN $2::boolean THEN CURRENT_TIMESTAMP END WHERE id = $1', [tablet.id, tablet.away]);
        await tell(row.circle_id, row, 'tablet_offline', '/around', (lang) => (tablet.away ? {
            title: pick(lang, { fr: `Tablette hors de portée : ${tablet.name}`, en: `Tablet out of reach: ${tablet.name}`, es: `Tableta sin conexión: ${tablet.name}`, de: `Tablet nicht erreichbar: ${tablet.name}` }),
            message: pick(lang, {
                fr: "Aucun signe depuis plus de 30 minutes. Vérifiez la prise et le wifi. En attendant, elle ne reçoit rien de nouveau et son bouton d'aide ne vous parvient peut-être pas.",
                en: 'Nothing heard for more than 30 minutes. Check its plug and the wifi. Until it is back, nothing new reaches it and its help button may not reach you.',
                es: 'Sin señal desde hace más de 30 minutos. Compruebe el enchufe y el wifi. Mientras tanto no recibe nada nuevo y es posible que su botón de ayuda no le llegue.',
                de: 'Seit mehr als 30 Minuten kein Zeichen. Bitte Stecker und WLAN prüfen. Bis dahin kommt nichts Neues an, und der Hilfeknopf erreicht Sie vielleicht nicht.',
            }),
        } : {
            title: pick(lang, { fr: `Tablette de retour : ${tablet.name}`, en: `Tablet back: ${tablet.name}`, es: `Tableta de nuevo en línea: ${tablet.name}`, de: `Tablet wieder da: ${tablet.name}` }),
            message: pick(lang, { fr: 'Elle est de nouveau connectée.', en: 'It is connected again.', es: 'Vuelve a estar conectada.', de: 'Es ist wieder verbunden.' }),
        }));
    }
}

/** Today's question while it waits for an answer. */
export async function openCheckin(circleId: string): Promise<{ id: string } | null> {
    const { rows } = await query('SELECT id FROM checkins WHERE circle_id = $1 AND day = CURRENT_DATE AND answered_at IS NULL', [circleId]);
    return (rows[0] as { id: string } | undefined) ?? null;
}

export async function answerCheckin(circleId: string, answer: 'fine' | 'not_good'): Promise<boolean> {
    const { rows } = await query(
        `UPDATE checkins SET answered_at = CURRENT_TIMESTAMP, answer = $2 WHERE circle_id = $1 AND day = CURRENT_DATE AND answered_at IS NULL
         RETURNING (SELECT first_name FROM care_recipients r WHERE r.circle_id = $1) AS first_name,
                   (SELECT u.language FROM circle_members m JOIN users u ON u.id = m.user_id WHERE m.circle_id = $1 AND m.role = 'admin' ORDER BY m.created_at LIMIT 1) AS language`,
        [circleId, answer]
    );
    const row = rows[0] as { first_name: string | null; language: string | null } | undefined;
    if (!row) return false;
    const good: Record<TextLang, string> = { fr: 'A répondu : tout va bien.', en: 'Answered: I am fine.', es: 'Ha respondido: estoy bien.', de: 'Hat geantwortet: mir geht es gut.' };
    const bad: Record<TextLang, string> = { fr: 'A répondu : pas très bien.', en: 'Answered: not so good.', es: 'Ha respondido: no muy bien.', de: 'Hat geantwortet: nicht so gut.' };
    await query(`INSERT INTO journal_entries (circle_id, author_name, type, content, data) VALUES ($1, $2, 'mood', $3, $4)`,
        [circleId, row.first_name?.trim() || 'Kiosk', pick(pickLang(row.language), answer === 'fine' ? good : bad), JSON.stringify({ source: 'checkin', answer })]);
    await query(`INSERT INTO presence_signals (circle_id, source, kind, payload) VALUES ($1, 'tablet', 'checkin', '{}')`, [circleId]);
    if (answer === 'not_good') {
        await tell(circleId, await loadWatch(circleId), 'checkin_not_good', '/', (lang) => ({
            title: at(row.first_name, {
                fr: (n) => `${n} ne se sent pas très bien`, en: (n) => `${n} is not feeling so good`, es: (n) => `${n} no se encuentra muy bien`, de: (n) => `${n} fühlt sich nicht so gut`,
            }, bad, lang),
            message: pick(lang, {
                fr: "C'est la réponse donnée sur la tablette ce matin. Pensez à appeler.", en: 'That was the answer on the tablet this morning. Please call.',
                es: 'Es la respuesta dada en la tableta esta mañana. Llame, por favor.', de: 'Das war die Antwort auf dem Tablet heute Morgen. Bitte rufen Sie an.',
            }),
        }));
    }
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    await broadcastToCircle(circleId, { type: 'update', entity: 'presence', action: 'updated' });
    return true;
}

export async function runDayWatch(due: Parameters<typeof watchRoutine>[2], now: Date = new Date(), uptime: number = process.uptime()): Promise<void> {
    const { rows } = await query(
        `SELECT w.circle_id, w.routine_alerts, w.routine_minutes, w.checkin, to_char(w.checkin_time, 'HH24:MI') AS checkin_time, w.answer_minutes,
                w.tablet_alerts, w.email, w.member_ids, w.away_from, w.away_to, r.first_name
         FROM day_watch w LEFT JOIN care_recipients r ON r.circle_id = w.circle_id WHERE w.routine_alerts OR w.checkin OR w.tablet_alerts`
    );
    const pad = (n: number) => String(n).padStart(2, '0');
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    for (const row of rows as WatchRow[]) {
        if (isAway(row.away_from, row.away_to, today)) continue;
        // One circle's trouble must not silence the others.
        try {
            if (row.routine_alerts) await watchRoutine(row, now, due);
            if (row.checkin) await watchMorning(row, now);
            if (row.tablet_alerts) await watchTablets(row, now, uptime);
        } catch (error) {
            logger.error('day_watch.failed', { circleId: row.circle_id, error: error instanceof Error ? error.message : String(error) });
        }
    }
}

export function startDayWatch(due: Parameters<typeof watchRoutine>[2]): void {
    cron.schedule('* * * * *', () => {
        runDayWatch(due).catch((error: unknown) => logger.error('day_watch.tick_failed', { error: error instanceof Error ? error.message : String(error) }));
    });
    logger.info('day_watch.started');
}
