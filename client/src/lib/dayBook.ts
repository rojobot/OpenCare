/**
 * The Day Book tablet style: how a day becomes one list, one "next" card and a
 * few rows. Pure functions, so that every rule can be tested (tests/client/dayBook).
 */

/** Whose line it is, on a tablet shared by two people. `at`: 0 or 1, for the colour. */
export interface Owner { id: string; name: string; at: number }

export interface BookIntake {
    id: string;
    due_at: string;
    status: 'pending' | 'taken' | 'skipped' | 'missed';
    confirmed_at: string | null;
    medication_name: string;
    dosage: string | null;
    form?: string | null;
    quantity?: number | string | null;
    unit?: string | null;
    with_food?: string | null;
    instructions?: string | null;
}
export interface BookEvent { id: string; title: string; category: string; location: string | null; start_time: string; end_time?: string | null; members?: { name: string }[]; /** Nobody in particular when both have it. */ who?: Owner }
export interface RoutineItem { id: string; title: string; time: string | null; done_at: string | null }
export interface BookMedicine {
    id: string; name: string; dosage: string | null; form: string | null; instructions: string | null;
    with_food: string | null; prn: boolean; updated_at: string; refill_soon: boolean; days_left: number | null;
    schedules: { time: string; quantity: number | string; unit: string | null }[];
}
export interface BookVital { type: 'glucose' | 'bp' | 'weight'; value: number | string; value2: number | string | null; measured_at: string; who?: Owner }
export interface BookNote { id: string; author_name: string; content: string; created_at: string; who?: Owner }
export interface BookShoppingItem { id: string; name: string; is_checked: boolean; added_by_name: string | null; created_at: string; who?: Owner }
export interface BookPerson { id: string; name: string; category: string; phone: string | null; organization: string | null; avatar_url: string | null;
    /** Chosen by the family to come first. */
    first?: boolean; who?: Owner }
export interface BookList { id: string; title: string; items: { text: string; detail: string; date: string | null }[]; updated_by_name: string | null; updated_at: string }
export interface BookMessage { id: string; author_name: string; content: string; has_photo: boolean; created_at: string; who?: Owner }
export interface BookVisit { id: string; clinician: string; visit_at: string; hidden: string[]; sections: string[]; items: string[] }
export interface DayBookData {
    /** "Are you all right?", waiting for an answer. */
    checkin: { id: string } | null;
    /** The next doctor visit being prepared. */
    visit: BookVisit | null;
    messages: BookMessage[]; photos: { id: string; author_name: string; who?: Owner }[];
    routine: RoutineItem[]; upcoming: BookEvent[]; allergies: string[]; medicines: BookMedicine[];
    vitals: BookVital[]; notes: BookNote[]; shopping: BookShoppingItem[]; people: BookPerson[];
    /** The number to call for help, as the family set it. */
    emergency: string | null;
    /** Who and where the resident is, and the lists the family wrote for them. */
    me: { name: string; address: string | null; phone: string | null }; lists: BookList[];
}

const MINUTE = 60_000;
/** Doses can be ticked from half an hour before (as on the server, lib/intakes). */
export const DUE_BEFORE_MS = 30 * MINUTE;
export const LATE_AFTER_MS = 60 * MINUTE;
/**
 * After this a dose is no longer offered: the screen says to ask first. Four hours is
 * the server's own limit. The final rule needs a pharmacist's agreement.
 */
export const TOO_LATE_AFTER_MS = 4 * 60 * MINUTE;

export type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night';
export const partOfDay = (hour: number): PartOfDay =>
    hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : hour >= 17 && hour < 21 ? 'evening' : 'night';

export type PillPeriod = 'morning' | 'midday' | 'evening' | 'bedtime';
export const pillPeriod = (hour: number): PillPeriod =>
    hour >= 4 && hour < 11 ? 'morning' : hour >= 11 && hour < 16 ? 'midday' : hour >= 16 && hour < 20 ? 'evening' : 'bedtime';

/** Yes or no to a card on the screen. Only a clear, short yes counts (the server's lib/rexWords says the same). */
export function yesOrNo(text: string): 'yes' | 'no' | null {
    const said = text.toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^((hey|ok|okay) )?rex /, '');
    if (/\b(no|nope|not|don't|cancel|stop|never mind|wait|leave it)\b/.test(said)) return 'no';
    return /^(yes|yeah|yep|yup|please do|go ahead|that's right|correct|do it|sure)\b/.test(said) && !/\b(but|maybe|later|think|guess|perhaps|what|which|who|if|or)\b/.test(said) && said.split(' ').length <= 6 ? 'yes' : null;
}

export type Clothing = 'veryCold' | 'cold' | 'cool' | 'mild' | 'warm' | 'hot';
/** What to wear for how it feels outside, and what the day's weather adds to it. */
export function clothing(feelsLikeC: number, dayCode: number): { wear: Clothing; also: 'umbrella' | 'slippery' | null } {
    const wear = feelsLikeC <= -10 ? 'veryCold' : feelsLikeC <= 3 ? 'cold' : feelsLikeC <= 12 ? 'cool' : feelsLikeC <= 20 ? 'mild' : feelsLikeC <= 27 ? 'warm' : 'hot';
    // Snow and freezing rain first: a fall is worse than a wet coat.
    const slippery = [56, 57, 66, 67, 85, 86].includes(dayCode) || (dayCode >= 71 && dayCode <= 77);
    return { wear, also: slippery ? 'slippery' : dayCode >= 51 ? 'umbrella' : null };
}

/** Quiet hours usually run over midnight. Equal times mean no quiet hours. */
export function isQuiet(now: Date, start: string, end: string): boolean {
    const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    const [from, to, at] = [minutes(start), minutes(end), now.getHours() * 60 + now.getMinutes()];
    return from <= to ? at >= from && at < to : at >= from || at < to;
}

export type ItemState = 'done' | 'due' | 'late' | 'missed' | 'todo';
export interface DayItem {
    key: string;
    kind: 'pills' | 'routine';
    /** Routine only: its own words. Pills are named by their period. */
    title: string | null;
    period: PillPeriod | null;
    due: Date | null;
    state: ItemState;
    doneAt: string | null;
    routineId: string | null;
    intakes: BookIntake[];
    who?: Owner;
}

/** Pills due together are one line. Nothing is ever dropped, not even a missed dose. */
export function buildMyDay(intakes: BookIntake[], routine: RoutineItem[], now: Date): DayItem[] {
    const byTime = new Map<string, BookIntake[]>();
    for (const intake of intakes) byTime.set(intake.due_at, [...(byTime.get(intake.due_at) ?? []), intake]);

    const pills = Array.from(byTime.entries()).map(([dueAt, group]): DayItem => {
        const due = new Date(dueAt);
        const open = group.filter((i) => i.status === 'pending' || i.status === 'missed');
        const late = now.getTime() - due.getTime();
        const state: ItemState = open.length === 0 ? 'done'
            : open.some((i) => i.status === 'missed') || late > TOO_LATE_AFTER_MS ? 'missed'
                : late > LATE_AFTER_MS ? 'late'
                    : late >= -DUE_BEFORE_MS ? 'due' : 'todo';
        return {
            key: `pills-${dueAt}`, kind: 'pills', title: null, period: pillPeriod(due.getHours()), due, state, routineId: null, intakes: group,
            doneAt: state === 'done' ? group.map((i) => i.confirmed_at).filter((x): x is string => Boolean(x)).sort().pop() ?? null : null,
        };
    });

    const items = routine.map((item): DayItem => {
        const due = item.time ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(item.time.slice(0, 2)), Number(item.time.slice(3, 5))) : null;
        const late = due ? now.getTime() - due.getTime() : -Infinity;
        return {
            key: `routine-${item.id}`, kind: 'routine', title: item.title, period: null, due, routineId: item.id, intakes: [], doneAt: item.done_at,
            state: item.done_at ? 'done' : late > LATE_AFTER_MS ? 'late' : late >= 0 ? 'due' : 'todo',
        };
    });

    return [...pills, ...items].sort((a, b) => (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity));
}

export type TitleKind = 'note' | 'message' | 'dinner' | null;
/** "Note: Hairdresser cancelled". A separator is needed, so "Note buy milk" stays an appointment. */
export function readTitle(title: string): { kind: TitleKind; text: string } {
    const match = /^\s*(note|message|msg|dinner|souper|d[iî]ner)\s*[:\-–—]\s*(\S.*)$/i.exec(title);
    if (!match) return { kind: null, text: title.trim() };
    const word = match[1].toLowerCase();
    return { kind: word === 'note' ? 'note' : word === 'message' || word === 'msg' ? 'message' : 'dinner', text: match[2].trim() };
}

export type NextWord = 'late' | 'now' | 'soon' | 'next';
export interface NextThing { word: NextWord; at: Date; item: DayItem | null; event: BookEvent | null }

/** The one thing that needs the resident: a late item first, then whatever comes soonest. */
export function nextThing(items: DayItem[], events: BookEvent[], now: Date): NextThing | null {
    const waiting = items.filter((i) => i.due && (i.state === 'late' || i.state === 'due' || i.state === 'todo'))
        .map((item) => ({ at: item.due!, item, event: null as BookEvent | null }));
    const coming = events.filter((e) => readTitle(e.title).kind === null)
        .filter((e) => new Date(e.end_time ?? e.start_time).getTime() >= now.getTime() - (e.end_time ? 0 : 15 * MINUTE))
        .map((event) => ({ at: new Date(event.start_time), item: null as DayItem | null, event }));
    const first = [...waiting, ...coming].sort((a, b) => a.at.getTime() - b.at.getTime())[0];
    if (!first) return null;
    const until = first.at.getTime() - now.getTime();
    return { ...first, word: first.item?.state === 'late' ? 'late' : until <= 0 ? 'now' : until <= 60 * MINUTE ? 'soon' : 'next' };
}

/** Pages instead of scrolling: the last place on a page is kept for the More button, unless `each` says it has its own room. */
export function pageOf<T>(items: T[], size: number, page: number, each: number = size - 1): { shown: T[]; pages: number; page: number } {
    if (items.length <= size) return { shown: items, pages: 1, page: 0 };
    const pages = Math.ceil(items.length / each);
    const at = page % pages;
    return { shown: items.slice(at * each, at * each + each), pages, page: at };
}

/**
 * Pages filled by height, for lines that must never be cut short (a dose is read
 * whole or not at all). `cost` gives a line's height knowing the one above it.
 */
export function packPages<T>(items: T[], cost: (item: T, above: T | undefined) => number, limit: number, limitWithMore: number): T[][] {
    const fill = (room: number): T[][] => {
        const pages: T[][] = [];
        let used = 0;
        for (const item of items) {
            const page = pages[pages.length - 1];
            const height = cost(item, page?.[page.length - 1]);
            if (page && used + height <= room) { page.push(item); used += height; }
            else { pages.push([item]); used = cost(item, undefined); }
        }
        return pages;
    };
    const whole = fill(limit);
    return whole.length <= 1 ? whole : fill(limitWithMore);
}

/** Ticks saved on the tablet without internet, waiting to be sent. Value: when it was ticked, or null for a tick taken off. */
export interface PendingTicks { intakes: Record<string, string | null>; routine: Record<string, string | null> }
export const NO_PENDING: PendingTicks = { intakes: {}, routine: {} };
export const hasPending = (p: PendingTicks): boolean => Object.keys(p.intakes).length + Object.keys(p.routine).length > 0;

/** The day as the resident left it, whatever the server has heard so far. */
export function withPending(intakes: BookIntake[], routine: RoutineItem[], pending: PendingTicks): { intakes: BookIntake[]; routine: RoutineItem[] } {
    return {
        intakes: intakes.map((i) => (i.id in pending.intakes
            ? { ...i, status: pending.intakes[i.id] ? 'taken' as const : 'pending' as const, confirmed_at: pending.intakes[i.id] } : i)),
        routine: routine.map((r) => (r.id in pending.routine ? { ...r, done_at: pending.routine[r.id] } : r)),
    };
}
