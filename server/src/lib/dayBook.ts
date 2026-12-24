import { query } from '../db';
import { getPublicSettings } from './circleSettings';
import { openCheckin } from './dayWatch';
import { visitForTablet } from './doctorVisits';
import { listsForTablet } from './infoLists';
import { sameContactPerson } from './normalize';
import { messagesForTablet } from './tabletMessages';
import { expandEventOccurrences, toLocalISO } from '../routes/events';

/**
 * What the Day Book tablet style shows beyond today's snapshot (lib/todaySnapshot):
 * the daily routine, the next days, people to call, medicines as recorded, the
 * latest readings, notes meant for the resident and the shopping list.
 *
 * Only things written FOR the resident come here. The carers' own chat, their notes
 * to each other and the care plan talk ABOUT the person and stay off this screen.
 */

export const ROUTINE_CATEGORY = 'routine';
const DAY_MS = 24 * 60 * 60 * 1000;
const UPCOMING_DAYS = 14;
const UPCOMING_SHOWN = 20;
const MAX_PEOPLE = 24;

/** "HH:MM", null to clear it, undefined when it is not a time. */
export function parseTimeOfDay(value: unknown): string | null | undefined {
    if (value === null || value === undefined || value === '') return null;
    return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:\d{2})?$/.test(value) ? value.slice(0, 5) : undefined;
}

/** The Day Book part of a tablet's display settings, unknown values left out. */
export function dayBookSettings(body: Record<string, unknown>): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    if (body.style === 'daybook' || body.style === 'classic') patch.style = body.style;
    if (body.look === 'opencare' || body.look === 'paper') patch.look = body.look;
    if (body.theme === 'light' || body.theme === 'dark') patch.theme = body.theme;
    if (typeof body.photoFrame === 'boolean') patch.photoFrame = body.photoFrame;
    if (typeof body.canCall === 'boolean') patch.canCall = body.canCall;
    if (typeof body.hideHealth === 'boolean') patch.hideHealth = body.hideHealth;
    if (typeof body.listen === 'boolean') patch.listen = body.listen;
    if (typeof body.nightHelp === 'boolean') patch.nightHelp = body.nightHelp;
    if (body.voiceSpeed === 'slow' || body.voiceSpeed === 'normal') patch.voiceSpeed = body.voiceSpeed;
    for (const key of ['quietStart', 'quietEnd'] as const) {
        const time = parseTimeOfDay(body[key]);
        if (time) patch[key] = time;
    }
    return patch;
}

/**
 * When a tick was really made, for one saved without internet and sent later.
 * Only the last day is believed; anything else means "now".
 */
export function tickedAt(value: unknown, now: Date = new Date()): string | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const age = now.getTime() - value;
    return age >= 0 && age <= DAY_MS ? toLocalISO(new Date(value)) : null;
}

export interface RoutineRow {
    id: string;
    title: string;
    frequency: string | null;
    due_date: string | null;
    time_of_day: string | null;
    is_completed: boolean;
    completed_at: string | null;
    created_at: string;
}
export interface RoutineItem { id: string; title: string; time: string | null; done_at: string | null }

/** Which routine tasks belong to this day. The frequencies are the values the Tasks page stores. */
export function routineForDay(rows: RoutineRow[], now: Date): RoutineItem[] {
    const today = toLocalISO(now).slice(0, 10);
    const day = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`);
    return rows.filter((row) => {
        const start = row.due_date ? row.due_date.slice(0, 10) : null;
        const doneOn = row.is_completed && row.completed_at ? row.completed_at.slice(0, 10) : null;
        const anchor = day(start ?? row.created_at);
        switch (row.frequency) {
            case 'Quotidien': return !start || start <= today;
            case 'Hebdomadaire': return (!start || start <= today) && anchor.getDay() === now.getDay();
            case 'Mensuel': return (!start || start <= today) && anchor.getDate() === now.getDate();
            case 'Annuel': return (!start || start <= today) && anchor.getDate() === now.getDate() && anchor.getMonth() === now.getMonth();
            // Once: on its day, or every day until done when it has none.
            default: return start ? start === today : doneOn === null || doneOn === today;
        }
    }).map((row) => ({
        id: row.id,
        title: row.title,
        time: row.time_of_day ? row.time_of_day.slice(0, 5) : null,
        // A tick from another day never counts for today.
        done_at: row.is_completed && row.completed_at?.slice(0, 10) === today ? row.completed_at : null,
    }));
}

/** Today's timed items still to do, not yet told to the family (lib/dayWatch). */
export async function untickedRoutine(circleId: string, now: Date): Promise<{ id: string; title: string; time: string }[]> {
    const { rows } = await query(
        `SELECT id, title, frequency, due_date, time_of_day, is_completed, completed_at, created_at FROM tasks
         WHERE circle_id = $1 AND category = $2 AND time_of_day IS NOT NULL AND (alerted_on IS NULL OR alerted_on < CURRENT_DATE)`,
        [circleId, ROUTINE_CATEGORY]
    );
    return routineForDay(rows as RoutineRow[], now).flatMap((item) => (item.time && !item.done_at ? [{ id: item.id, title: item.title, time: item.time }] : []));
}

/** Whole days of stock left, or null when it cannot be known. Always an estimate. */
export function daysOfStock(stock: unknown, schedules: { quantity: unknown; days_of_week: unknown }[]): number | null {
    if (stock === null || stock === undefined) return null;
    const perDay = schedules.reduce((sum, s) => {
        const days = Array.isArray(s.days_of_week) ? s.days_of_week.length : 7;
        return sum + (Number(s.quantity) * days) / 7;
    }, 0);
    const left = Number(stock);
    return perDay > 0 && Number.isFinite(left) ? Math.max(0, Math.floor(left / perDay)) : null;
}

export const splitAllergies = (text: string | null | undefined): string[] =>
    (text ?? '').split(/[,;\n]+/).map((part) => part.trim()).filter(Boolean);

interface MemberRow { id: string; name: string; email: string | null; avatar_url: string | null; phone: string | null }
interface ContactRow { id: string; name: string; email: string | null; category: string; phone: string | null; organization: string | null; photo: string | null; tablet_place: number | null }
export interface TabletPerson { id: string; name: string; category: string; phone: string | null; organization: string | null; avatar_url: string | null; first: boolean }

/**
 * Everyone on the People page, once each. The family's address book decides: its entry
 * replaces the account of the same person, gives the order, and can keep somebody off.
 */
export function peopleForTablet(members: MemberRow[], contacts: ContactRow[]): TabletPerson[] {
    const accounts = members.filter((m) => !contacts.some((c) => sameContactPerson(c, m)))
        .map((m) => ({ id: m.id, name: m.name, category: 'family', phone: m.phone, organization: null as string | null, avatar_url: m.avatar_url, place: null as number | null }));
    const known = contacts.filter((c) => c.tablet_place !== 0).map((c) => {
        const account = members.find((m) => sameContactPerson(c, m));
        return {
            id: c.id, name: c.name, category: c.category, phone: c.phone || account?.phone || null, organization: c.organization,
            avatar_url: c.photo ?? account?.avatar_url ?? null, place: c.tablet_place,
        };
    }).filter((c) => c.phone || c.avatar_url || c.place !== null);
    // A stable sort: the rest stay as they came, the ones with a number first.
    return [...accounts, ...known]
        .sort((a, b) => (a.place ?? 9) - (b.place ?? 9) || Number(!a.phone) - Number(!b.phone))
        .slice(0, MAX_PEOPLE)
        .map(({ place, ...person }) => ({ ...person, first: place !== null }));
}

export async function loadDayBook(circleId: string, now: Date = new Date()) {
    // Yesterday's ticks on repeating items are cleared, so family see today's state too.
    await query(
        `UPDATE tasks SET is_completed = FALSE, completed_at = NULL, completed_by = NULL
         WHERE circle_id = $1 AND category = $2 AND is_completed
           AND frequency IN ('Quotidien', 'Hebdomadaire', 'Mensuel', 'Annuel') AND completed_at::date < CURRENT_DATE`,
        [circleId, ROUTINE_CATEGORY]
    );
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const to = new Date(from.getTime() + UPCOMING_DAYS * DAY_MS);
    const [visit, checkin, family, routine, events, recipient, medicines, vitals, notes, shopping, members, contacts, lists, settings] = await Promise.all([
        visitForTablet(circleId),
        openCheckin(circleId),
        messagesForTablet(circleId),
        query('SELECT id, title, frequency, due_date, time_of_day, is_completed, completed_at, created_at FROM tasks WHERE circle_id = $1 AND category = $2 ORDER BY time_of_day NULLS LAST, created_at', [circleId, ROUTINE_CATEGORY]),
        query(
            `SELECT * FROM events WHERE circle_id = $1 AND start_time <= $3 AND (rrule IS NOT NULL OR start_time >= $2) ORDER BY start_time`,
            [circleId, toLocalISO(from), toLocalISO(to)]
        ),
        query('SELECT first_name, last_name, address, phone, allergies FROM care_recipients WHERE circle_id = $1', [circleId]),
        query(
            `SELECT m.id, m.name, m.dosage, m.form, m.instructions, m.with_food, m.prn, m.stock_quantity, m.stock_alert_threshold, m.updated_at,
                    COALESCE(json_agg(json_build_object('time', to_char(s.time_of_day, 'HH24:MI'), 'quantity', s.quantity, 'unit', s.unit, 'days_of_week', s.days_of_week)
                             ORDER BY s.time_of_day) FILTER (WHERE s.id IS NOT NULL), '[]') AS schedules
             FROM medications m LEFT JOIN medication_schedules s ON s.medication_id = m.id
             WHERE m.circle_id = $1 AND m.active AND (m.start_date IS NULL OR m.start_date <= CURRENT_DATE) AND (m.end_date IS NULL OR m.end_date >= CURRENT_DATE)
             GROUP BY m.id ORDER BY m.name`,
            [circleId]
        ),
        query(
            `SELECT DISTINCT ON (type) type, value, value2, measured_at FROM vitals
             WHERE circle_id = $1 AND type IN ('glucose', 'bp', 'weight') ORDER BY type, measured_at DESC`,
            [circleId]
        ),
        query(
            `SELECT id, author_name, content, created_at FROM circle_notes
             WHERE circle_id = $1 AND on_tablet AND (expires_at IS NULL OR expires_at > $2) ORDER BY created_at DESC LIMIT 20`,
            [circleId, toLocalISO(now)]
        ),
        query(
            `SELECT i.id, i.name, i.is_checked, i.created_at, u.name AS added_by_name
             FROM shopping_items i LEFT JOIN users u ON u.id = i.added_by
             WHERE i.circle_id = $1 ORDER BY i.is_checked, i.created_at DESC LIMIT 60`,
            [circleId]
        ),
        // A family phone number shows only when that person chose to share it.
        query(
            `SELECT m.id, m.role, u.name, u.email, u.avatar_url, CASE WHEN u.share_phone THEN u.phone END AS phone
             FROM circle_members m JOIN users u ON u.id = m.user_id
             WHERE m.circle_id = $1 ORDER BY u.name`,
            [circleId]
        ),
        query(
            `SELECT id, name, email, category, phone, organization, photo, tablet_place FROM contacts WHERE circle_id = $1
             ORDER BY CASE category WHEN 'family' THEN 0 WHEN 'neighbor' THEN 1 WHEN 'aide' THEN 2 WHEN 'nurse' THEN 3 WHEN 'doctor' THEN 4 ELSE 5 END, name`,
            [circleId]
        ),
        listsForTablet(circleId),
        getPublicSettings(circleId),
    ]);

    const nameOf = new Map((members.rows as MemberRow[]).map((m) => [m.id, m.name]));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const upcoming = (events.rows as any[]).flatMap((event) =>
        expandEventOccurrences(event, from, to).map((occ) => ({
            id: event.id as string, title: event.title as string, category: event.category as string,
            location: (event.location as string | null) ?? null, start_time: toLocalISO(occ.start),
            members: (Array.isArray(event.member_ids) ? event.member_ids as string[] : []).flatMap((id) => (nameOf.has(id) ? [{ name: nameOf.get(id)! }] : [])),
        }))
    ).sort((a, b) => a.start_time.localeCompare(b.start_time)).slice(0, UPCOMING_SHOWN);
    const person = recipient.rows[0] as { first_name: string | null; last_name: string | null; address: string | null; phone: string | null } | undefined;

    return {
        me: { name: [person?.first_name, person?.last_name].filter(Boolean).join(' '), address: person?.address ?? null, phone: person?.phone ?? null },
        lists,
        emergency: settings.emergency_numbers,
        visit,
        checkin,
        ...family,
        routine: routineForDay(routine.rows as RoutineRow[], now),
        upcoming,
        allergies: splitAllergies(recipient.rows[0]?.allergies),
        medicines: medicines.rows.map(({ stock_quantity, stock_alert_threshold, ...m }) => {
            const low = stock_quantity !== null && stock_alert_threshold !== null && Number(stock_quantity) <= Number(stock_alert_threshold);
            return { ...m, refill_soon: low, days_left: m.prn ? null : daysOfStock(stock_quantity, m.schedules) };
        }),
        vitals: vitals.rows,
        notes: notes.rows,
        shopping: shopping.rows,
        people: peopleForTablet(
            (members.rows as (MemberRow & { role: string })[]).filter((m) => m.role === 'admin' || m.role === 'family'),
            contacts.rows as ContactRow[]
        ),
    };
}
