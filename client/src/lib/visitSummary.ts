import type { TFunction } from 'i18next';
import { formatClock, intlLocale } from '../i18n/format';
import { formatAmount } from './medications';
import { formatVital, type UnitSystem, type VitalType } from './units';

export type Section = 'medicines' | 'changes' | 'refills' | 'doses' | 'routine' | 'checkins' | 'help' | 'vitals' | 'appointments' | 'questions';
export interface VisitItem { id: string; kind: 'question' | 'resident'; text: string; done: boolean; author_name: string | null }
export interface VisitSummary {
    visit: { id: string; clinician: string; visit_at: string; since: string; hidden: Section[]; held_back: Section[]; status: 'draft' | 'approved'; approved_at: string | null; shared_at: string | null };
    items: VisitItem[];
    period: { since: string; until: string; days: number };
    recipient: { name: string; birth_date: string | null; gp_name: string | null } | null;
    consent: { by: string; at: string } | null;
    allergies: string[];
    medicines: { id: string; name: string; dosage: string | null; form: string | null; instructions: string | null; prn: boolean; schedules: { time: string; quantity: number | string; unit: string | null }[] }[];
    changes: { title: string; action: string; was: string | null; now: string | null; occurred_at: string }[];
    refills: { id: string; name: string; dosage: string | null; refills_left: number | null; prescription_ends: string | null; days_left: number | null }[];
    doses: { name: string; due: number; ticked: number; skipped: number; not_ticked: number }[];
    routine: { title: string; days: number }[];
    checkins: { day: string; answer: string | null; no_answer: boolean }[];
    help: { created_at: string }[];
    vitals: { type: VitalType; readings: number; days: number; lowest: number; highest: number; last: number; last2: number | null; last_at: string }[];
    appointments: { title: string; start_time: string }[];
    days_with_ticks: number;
}
/** Left out by the family, or kept out by the resident, whose choice only they can change. */
export const isOut = (s: VisitSummary, section: Section): boolean => s.visit.hidden.includes(section) || s.visit.held_back.includes(section);
export interface Block { section: Section; title: string; lines: string[] }

export const day = (value: string): string =>
    new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value.length === 10 ? `${value}T12:00:00` : value));
const strength = (name: string, dosage: string | null) => [name, dosage].filter(Boolean).join(' ');

/**
 * The summary as plain lines, once, for the screen, the printer and the e-mail.
 * Counts and dates only. A section with nothing to say is left out, except that
 * missing records are always stated.
 */
export function summaryBlocks(t: TFunction, s: VisitSummary, units: UnitSystem): Block[] {
    const lines: Record<Section, string[]> = {
        questions: s.items.filter((i) => !i.done).map((i) => (i.kind === 'resident' ? `${i.text} (${t('visits:inTheirWords')})` : i.text)),
        refills: s.refills.map((r) => [strength(r.name, r.dosage),
            r.refills_left === 0 ? t('visits:noRefills') : r.refills_left !== null ? t('visits:refillsLeft', { count: r.refills_left }) : null,
            r.days_left !== null ? t('visits:daysLeft', { count: r.days_left }) : null,
            r.prescription_ends ? t('visits:ends', { date: day(r.prescription_ends) }) : null].filter(Boolean).join(', ')),
        medicines: s.medicines.map((m) => [strength(m.name, m.dosage), m.prn ? t('visits:whenNeeded') : null,
            ...m.schedules.map((x) => `${formatAmount(t, x.quantity, x.unit, m.form)} ${formatClock(`2000-01-01T${x.time}:00`)}`), m.instructions].filter(Boolean).join(', ')),
        changes: s.changes.map((c) => [day(c.occurred_at), t(`visits:change.${c.action}`, { name: c.title, defaultValue: c.title }), c.was && c.now ? t('visits:wasNow', { was: c.was, now: c.now }) : null].filter(Boolean).join(': ')),
        doses: s.doses.map((d) => t('visits:doseCount', { name: d.name, due: d.due, ticked: d.ticked, skipped: d.skipped, missed: d.not_ticked })),
        routine: s.routine.map((r) => t('visits:routineCount', { name: r.title, days: r.days, total: s.period.days })),
        checkins: s.checkins.map((c) => `${day(c.day)}: ${t(c.no_answer ? 'visits:noAnswer' : 'visits:notGood')}`),
        help: s.help.map((h) => `${day(h.created_at)}, ${formatClock(h.created_at)}`),
        vitals: s.vitals.map((v) => {
            const show = (value: number) => formatVital(v.type, value, null, units, intlLocale());
            const last = formatVital(v.type, v.last, v.last2, units, intlLocale());
            return t('visits:vital', { name: t(`visits:vitalNames.${v.type}`, { defaultValue: v.type }), last, date: day(v.last_at), low: show(v.lowest), high: show(v.highest), count: v.readings, days: v.days, total: s.period.days });
        }),
        appointments: s.appointments.map((a) => `${day(a.start_time)}: ${a.title}`),
    };
    const order: Section[] = ['questions', 'refills', 'medicines', 'changes', 'doses', 'routine', 'checkins', 'help', 'vitals', 'appointments'];
    return order.map((section) => ({ section, title: t(`visits:sections.${section}`), lines: lines[section] })).filter((b) => b.lines.length > 0);
}

/** The approved summary as an e-mail: allergies first, hidden sections gone, the fixed warnings kept. */
export function summaryText(t: TFunction, s: VisitSummary, units: UnitSystem): string {
    const list = (title: string, lines: string[]) => [title.toUpperCase(), ...lines.map((l) => `- ${l}`), ''].join('\n');
    return [
        [s.recipient?.name, s.recipient?.birth_date ? t('visits:born', { date: day(s.recipient.birth_date) }) : null].filter(Boolean).join(', '),
        t('visits:period', { since: day(s.period.since), until: day(s.period.until), clinician: s.visit.clinician }),
        t('visits:warning'), t('visits:gaps', { days: s.days_with_ticks, total: s.period.days }), '',
        list(t('visits:allergies'), s.allergies.length ? s.allergies : [t('visits:noAllergies')]),
        ...summaryBlocks(t, s, units).filter((b) => !isOut(s, b.section)).map((b) => list(b.title, b.lines)),
    ].join('\n');
}
