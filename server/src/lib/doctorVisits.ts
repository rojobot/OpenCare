import { query } from '../db';
import { expandEventOccurrences, toLocalISO } from '../routes/events';
import { splitAllergies } from './dayBook';
import { resolveTargets } from './escalation';
import { pick, pickLang } from './i18n';
import logger from './logger';
import { createNotification } from './notifications';
import { daysUntil, loadRefills, type MedicineRefill } from './refills';

/**
 * Doctor visits: the questions to bring, and a summary since the last visit.
 * Every figure is counted here from the records, with its dates. No AI writes
 * any of it, nothing is explained, and nothing leaves without the family's approval.
 */
export const SECTIONS = ['medicines', 'changes', 'refills', 'doses', 'routine', 'checkins', 'help', 'vitals', 'appointments', 'questions'] as const;
export type Section = (typeof SECTIONS)[number];
/** What the resident can keep out from their own tablet. */
export const RESIDENT_SECTIONS: Section[] = ['checkins', 'help', 'vitals', 'routine'];
export const isSection = (value: unknown): value is Section => (SECTIONS as readonly unknown[]).includes(value);

export const PREPARE_DAYS = 3;
const DEFAULT_SINCE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** "Doctor: Dr. Example" or a plain medical appointment. The clinician is what the family wrote. */
export const clinicianOf = (title: string): string => title.replace(/^\s*(doctor|docteur|m[eé]decin|doctora?|arzt)\s*[:\-–—]\s*/i, '').trim().slice(0, 255);

/**
 * Medicines to raise at this visit: no refills left, or running out (or its
 * prescription ending) before the visit after next, taken as the same gap again.
 */
export function refillsToAsk(medicines: MedicineRefill[], visit: Date, gapDays: number, now: Date): MedicineRefill[] {
    const horizon = Math.round((visit.getTime() - now.getTime()) / DAY_MS) + gapDays;
    return medicines.filter((m) => m.refills_left === 0
        || (m.prescription_ends !== null && daysUntil(m.prescription_ends, now) <= horizon)
        || (m.days_left !== null && m.refills_left !== null && m.days_left * (m.refills_left + 1) <= horizon));
}

export interface VisitRow {
    id: string; circle_id: string; event_id: string | null; clinician: string; visit_at: string; since: string;
    hidden: Section[]; held_back: Section[]; status: 'draft' | 'approved'; approved_by: string | null; approved_at: string | null; shared_at: string | null;
}

/** Drafts for the medical appointments of the next days. Safe to run as often as wanted. */
export async function prepareVisits(circleId: string, now: Date = new Date()): Promise<void> {
    const until = new Date(now.getTime() + PREPARE_DAYS * DAY_MS);
    // A cancelled appointment takes its draft away (its questions wait for the next one); a moved one moves it.
    await query(`UPDATE visit_items i SET visit_id = NULL FROM doctor_visits v WHERE v.id = i.visit_id AND v.circle_id = $1 AND v.event_id IS NULL AND v.visit_at >= $2`, [circleId, toLocalISO(now)]);
    await query('DELETE FROM doctor_visits WHERE circle_id = $1 AND event_id IS NULL AND visit_at >= $2', [circleId, toLocalISO(now)]);
    await query(
        `UPDATE doctor_visits v SET visit_at = e.start_time FROM events e
         WHERE v.circle_id = $1 AND e.id = v.event_id AND e.rrule IS NULL AND v.visit_at >= $2 AND v.visit_at <> e.start_time`, [circleId, toLocalISO(now)]);
    const { rows: events } = await query(
        `SELECT * FROM events WHERE circle_id = $1 AND start_time <= $3 AND (rrule IS NOT NULL OR start_time >= $2)
           AND (category = 'medical' OR title ~* '^\\s*(doctor|docteur|m[eé]decin|doctora?|arzt)\\s*[:–—-]')`,
        [circleId, toLocalISO(now), toLocalISO(until)]
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const event of events as any[]) {
        for (const occurrence of expandEventOccurrences(event, now, until)) {
            const visitAt = toLocalISO(occurrence.start);
            const clinician = clinicianOf(event.title) || event.title;
            const { rows } = await query(
                `INSERT INTO doctor_visits (circle_id, event_id, clinician, visit_at, since)
                 VALUES ($1, $2, $3::varchar, $4::timestamp, COALESCE(
                     (SELECT MAX(v.visit_at)::date FROM doctor_visits v WHERE v.circle_id = $1 AND LOWER(v.clinician) = LOWER($3::varchar) AND v.visit_at < $4::timestamp),
                     ($4::timestamp - make_interval(days => $5))::date))
                 ON CONFLICT (circle_id, event_id, visit_at) DO NOTHING RETURNING id`,
                [circleId, event.id, clinician, visitAt, DEFAULT_SINCE_DAYS]
            );
            const id = (rows[0] as { id: string } | undefined)?.id;
            if (!id) continue;
            // What was not dealt with last time comes back.
            await query(
                `INSERT INTO visit_items (circle_id, visit_id, kind, text, author_name)
                 SELECT $2, $1, i.kind, i.text, i.author_name FROM visit_items i
                 WHERE NOT i.done AND i.visit_id = (SELECT v.id FROM doctor_visits v WHERE v.circle_id = $2 AND LOWER(v.clinician) = LOWER($3::varchar) AND v.visit_at < $4::timestamp ORDER BY v.visit_at DESC LIMIT 1)`,
                [id, circleId, clinician, visitAt]
            );
            await query('UPDATE visit_items SET visit_id = $1 WHERE circle_id = $2 AND visit_id IS NULL', [id, circleId]);
            for (const target of await resolveTargets(circleId, [], ['admin', 'family'])) {
                const lang = pickLang(target.language);
                await createNotification({
                    userId: target.user_id, circleId, type: 'doctor_visit', relatedId: id, url: `/doctor-visits?visit=${id}`, tag: `visit-${id}`,
                    title: clinician,
                    message: pick(lang, {
                        fr: 'Le résumé pour ce rendez-vous est prêt à relire. Rien ne part sans votre accord.', en: 'The summary for this visit is ready to check. Nothing is sent without you.',
                        es: 'El resumen para esta cita está listo para revisar. No se envía nada sin usted.', de: 'Die Zusammenfassung für diesen Termin kann geprüft werden. Ohne Sie wird nichts verschickt.',
                    }),
                });
            }
        }
    }
}

/** Every morning, for every circle. One circle's trouble does not stop the others. */
export async function prepareAllVisits(): Promise<void> {
    const { rows } = await query('SELECT id FROM care_circles');
    for (const { id } of rows as { id: string }[]) {
        await prepareVisits(id).catch((error: unknown) => logger.error('visits.prepare_failed', { circleId: id, error: error instanceof Error ? error.message : String(error) }));
    }
}

export async function loadVisit(circleId: string, id: string): Promise<VisitRow | null> {
    const { rows } = await query('SELECT * FROM doctor_visits WHERE id = $1 AND circle_id = $2', [id, circleId]);
    return (rows[0] as VisitRow | undefined) ?? null;
}

/** Any change after approval asks for a new one. */
export const reopen = (id: string) => query(`UPDATE doctor_visits SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = $1`, [id]);

export const loadItems = async (visitId: string) =>
    (await query('SELECT id, kind, text, done, author_name FROM visit_items WHERE visit_id = $1 ORDER BY kind, created_at', [visitId])).rows;

export async function buildSummary(visit: VisitRow, now: Date = new Date()) {
    const until = new Date(Math.min(now.getTime(), new Date(visit.visit_at).getTime()));
    const since = new Date(`${visit.since}T00:00:00`);
    // The end is written in whole seconds: one more keeps what was done just now.
    const range = [visit.circle_id, toLocalISO(since), toLocalISO(new Date(until.getTime() + 1000))];
    const days = Math.max(1, Math.round((until.getTime() - since.getTime()) / DAY_MS));
    const [recipient, medicines, changes, doses, routine, checkins, help, vitals, appointments, refills, items, recorded] = await Promise.all([
        query('SELECT first_name, last_name, birth_date, allergies, gp_name, visit_consent_by, visit_consent_at FROM care_recipients WHERE circle_id = $1', [visit.circle_id]),
        query(
            `SELECT m.id, m.name, m.dosage, m.form, m.instructions, m.prn, m.with_food,
                    COALESCE(json_agg(json_build_object('time', to_char(s.time_of_day, 'HH24:MI'), 'quantity', s.quantity, 'unit', s.unit) ORDER BY s.time_of_day) FILTER (WHERE s.id IS NOT NULL), '[]') AS schedules
             FROM medications m LEFT JOIN medication_schedules s ON s.medication_id = m.id
             WHERE m.circle_id = $1 AND m.active AND (m.end_date IS NULL OR m.end_date >= CURRENT_DATE) GROUP BY m.id ORDER BY m.name`, [visit.circle_id]),
        query(
            `SELECT data->>'title' AS title, data->>'action' AS action, data->>'was' AS was, data->>'now' AS now, occurred_at FROM journal_entries
             WHERE circle_id = $1 AND type = 'log' AND data->>'source' = 'medications' AND data->>'action' NOT IN ('stock', 'refills') AND occurred_at BETWEEN $2 AND $3 ORDER BY occurred_at`, range),
        query(
            `SELECT m.name, COUNT(*)::int AS due, COUNT(*) FILTER (WHERE i.status = 'taken')::int AS ticked, COUNT(*) FILTER (WHERE i.status = 'skipped')::int AS skipped,
                    COUNT(*) FILTER (WHERE i.status IN ('missed', 'pending'))::int AS not_ticked
             FROM medication_intakes i JOIN medications m ON m.id = i.medication_id WHERE i.circle_id = $1 AND i.due_at BETWEEN $2 AND $3 GROUP BY m.name ORDER BY m.name`, range),
        query(
            `SELECT data->>'title' AS title, COUNT(DISTINCT occurred_at::date)::int AS days FROM journal_entries
             WHERE circle_id = $1 AND type = 'log' AND data->>'source' = 'tasks' AND data->>'action' = 'completed' AND occurred_at BETWEEN $2 AND $3
               AND data->>'title' IN (SELECT title FROM tasks WHERE circle_id = $1 AND category = 'routine') GROUP BY 1 ORDER BY 1`, range),
        query(
            `SELECT day, answer, alerted_at IS NOT NULL AND answered_at IS NULL AS no_answer FROM checkins
             WHERE circle_id = $1 AND asked_at BETWEEN $2 AND $3 AND (answer = 'not_good' OR (alerted_at IS NOT NULL AND answered_at IS NULL)) ORDER BY day`, range),
        query('SELECT created_at FROM help_requests WHERE circle_id = $1 AND created_at BETWEEN $2 AND $3 ORDER BY created_at', range),
        query(
            `SELECT type, COUNT(*)::int AS readings, COUNT(DISTINCT measured_at::date)::int AS days, MIN(value)::float8 AS lowest, MAX(value)::float8 AS highest,
                    (ARRAY_AGG(value::float8 ORDER BY measured_at DESC))[1] AS last, (ARRAY_AGG(value2::float8 ORDER BY measured_at DESC))[1] AS last2, MAX(measured_at) AS last_at
             FROM vitals WHERE circle_id = $1 AND type NOT IN ('mood', 'pain') AND measured_at BETWEEN $2 AND $3 GROUP BY type ORDER BY type`, range),
        query(
            `SELECT title, start_time FROM events WHERE circle_id = $1 AND category = 'medical' AND rrule IS NULL AND start_time BETWEEN $2 AND $3 AND id IS DISTINCT FROM $4 ORDER BY start_time`, [...range, visit.event_id]),
        loadRefills(visit.circle_id, now),
        loadItems(visit.id),
        query(`SELECT COUNT(DISTINCT confirmed_at::date)::int AS days FROM medication_intakes WHERE circle_id = $1 AND confirmed_at BETWEEN $2 AND $3`, range),
    ]);
    const person = recipient.rows[0] ?? null;
    const visitAt = new Date(visit.visit_at);
    return {
        visit, items,
        period: { since: visit.since, until: toLocalISO(until).slice(0, 10), days },
        recipient: person && { name: [person.first_name, person.last_name].filter(Boolean).join(' '), birth_date: person.birth_date, gp_name: person.gp_name },
        consent: person?.visit_consent_at ? { by: person.visit_consent_by as string, at: person.visit_consent_at as string } : null,
        // Always shown, first, whatever is hidden.
        allergies: splitAllergies(person?.allergies),
        medicines: medicines.rows, changes: changes.rows, doses: doses.rows, routine: routine.rows, checkins: checkins.rows,
        help: help.rows, vitals: vitals.rows, appointments: appointments.rows,
        refills: refillsToAsk(refills, visitAt, days, now).map((m) => ({ id: m.id, name: m.name, dosage: m.dosage, refills_left: m.refills_left, prescription_ends: m.prescription_ends, days_left: m.days_left })),
        // "Nothing ticked" can also mean the tablet was off: the reader is told how much is missing.
        days_with_ticks: recorded.rows[0].days as number,
    };
}
export type VisitSummary = Awaited<ReturnType<typeof buildSummary>>;

/** Something the resident wants to ask, in their own words: for the next visit, or kept until there is one. */
export async function addResidentQuestion(circleId: string, name: string, text: string): Promise<void> {
    const { rows } = await query(
        `INSERT INTO visit_items (circle_id, visit_id, kind, text, author_name)
         VALUES ($1, (SELECT id FROM doctor_visits WHERE circle_id = $1 AND visit_at >= CURRENT_TIMESTAMP ORDER BY visit_at LIMIT 1), 'resident', $2, $3) RETURNING visit_id`,
        [circleId, (text.charAt(0).toUpperCase() + text.slice(1)).slice(0, 500), name.slice(0, 100)]
    );
    if (rows[0].visit_id) await reopen(rows[0].visit_id);
}
export const residentQuestions = async (circleId: string): Promise<string[]> =>
    (await query(
        `SELECT i.text FROM visit_items i LEFT JOIN doctor_visits v ON v.id = i.visit_id
         WHERE i.circle_id = $1 AND NOT i.done AND (v.id IS NULL OR v.visit_at >= CURRENT_TIMESTAMP) ORDER BY i.created_at LIMIT 20`, [circleId])).rows.map((r) => r.text as string);

/** The next visit being prepared, as the resident sees it on the tablet. */
export async function visitForTablet(circleId: string) {
    const { rows } = await query(
        `SELECT id, clinician, visit_at, held_back AS hidden FROM doctor_visits WHERE circle_id = $1 AND visit_at >= CURRENT_TIMESTAMP ORDER BY visit_at LIMIT 1`, [circleId]);
    const visit = rows[0] as { id: string; clinician: string; visit_at: string; hidden: Section[] } | undefined;
    if (!visit) return null;
    const items = await loadItems(visit.id) as { text: string; done: boolean }[];
    return { ...visit, sections: RESIDENT_SECTIONS, items: items.filter((i) => !i.done).map((i) => i.text) };
}
