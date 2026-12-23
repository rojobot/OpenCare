import { query } from '../db';
import { createNotification } from './notifications';
import { daysOfStock } from './dayBook';
import { resolveTargets } from './escalation';
import { pick, pickLang, type TextLang } from './i18n';
import logger from './logger';

/**
 * Where each medicine stands with its refills. Estimates and dates only: nothing
 * here ever suggests skipping, stretching or stopping a medicine.
 */
export const REFILL_STATUSES = ['enough', 'refill_soon', 'ending', 'no_refills'] as const;
export type RefillStatus = (typeof REFILL_STATUSES)[number];
export const SOON_DAYS = 7;
export const ENDING_DAYS = 30;
export const URGENT_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RefillFacts { refills_left: number | null; prescription_ends: string | null; days_left: number | null; low: boolean }

/** Whole days from today to a date, negative once it has passed. */
export const daysUntil = (date: string, now: Date): number =>
    Math.round((new Date(`${date.slice(0, 10)}T12:00:00`).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime()) / DAY_MS);

/** The first that applies. null: nothing is known, so nothing is claimed. */
export function refillStatus(m: RefillFacts, now: Date): RefillStatus | null {
    if (m.refills_left === 0) return 'no_refills';
    if (m.prescription_ends && daysUntil(m.prescription_ends, now) <= ENDING_DAYS) return 'ending';
    if (m.low || (m.days_left !== null && m.days_left <= SOON_DAYS)) return 'refill_soon';
    return m.days_left !== null || m.refills_left !== null || m.prescription_ends ? 'enough' : null;
}

export interface MedicineRefill extends RefillFacts {
    id: string; circle_id: string; name: string; dosage: string | null; pharmacy: string | null; prescriber: string | null;
    last_filled: string | null; stock_quantity: string | null; told: RefillStatus | null; status: RefillStatus | null;
}

export async function loadRefills(circleId: string | null, now: Date = new Date()): Promise<MedicineRefill[]> {
    const { rows } = await query(
        `SELECT m.id, m.circle_id, m.name, m.dosage, m.pharmacy, m.prescriber, m.last_filled, m.refills_left, m.prescription_ends, m.prn,
                m.stock_quantity, m.stock_alert_threshold, m.refill_told AS told,
                COALESCE(json_agg(json_build_object('quantity', s.quantity, 'days_of_week', s.days_of_week)) FILTER (WHERE s.id IS NOT NULL), '[]') AS schedules
         FROM medications m LEFT JOIN medication_schedules s ON s.medication_id = m.id
         WHERE ($1::uuid IS NULL OR m.circle_id = $1) AND m.active AND (m.end_date IS NULL OR m.end_date >= CURRENT_DATE)
         GROUP BY m.id ORDER BY m.name`,
        [circleId]
    );
    return rows.map(({ schedules, prn, stock_alert_threshold, ...m }) => {
        const facts = {
            ...m,
            days_left: prn ? null : daysOfStock(m.stock_quantity, schedules),
            low: m.stock_quantity !== null && stock_alert_threshold !== null && Number(m.stock_quantity) <= Number(stock_alert_threshold),
        };
        return { ...facts, status: refillStatus(facts, now) } as MedicineRefill;
    });
}

const WHAT: Record<Exclude<RefillStatus, 'enough'>, Record<TextLang, string>> = {
    refill_soon: { fr: 'à renouveler bientôt', en: 'refill soon', es: 'reponer pronto', de: 'bald nachbestellen' },
    ending: { fr: "l'ordonnance se termine", en: 'the prescription is ending', es: 'la receta caduca pronto', de: 'das Rezept läuft ab' },
    no_refills: { fr: "plus de renouvellement : demander une nouvelle ordonnance", en: 'no refills left: ask for a new prescription', es: 'sin renovaciones: pida una receta nueva', de: 'keine Wiederholung mehr: neues Rezept verlangen' },
};
const CALL: Record<TextLang, string> = {
    fr: 'Il en reste très peu. Appelez le pharmacien ou le médecin maintenant.', en: 'Very little is left. Call the pharmacist or doctor now.',
    es: 'Queda muy poco. Llame ahora al farmacéutico o al médico.', de: 'Es ist nur noch sehr wenig da. Rufen Sie jetzt die Apotheke oder die Arztpraxis an.',
};

/** Tells the family once per change of status, not once a day. */
export async function tellRefills(now: Date = new Date()): Promise<void> {
    const changed = (await loadRefills(null, now)).filter((m) => m.status !== m.told);
    for (const m of changed) {
        try {
            await query('UPDATE medications SET refill_told = $2 WHERE id = $1', [m.id, m.status]);
            if (!m.status || m.status === 'enough') continue;
            const status = m.status;
            for (const target of await resolveTargets(m.circle_id, [], ['admin', 'family'])) {
                const lang = pickLang(target.language);
                await createNotification({
                    userId: target.user_id, circleId: m.circle_id, type: 'refill', relatedId: m.id, url: '/medications', tag: `refill-${m.id}`,
                    title: `💊 ${m.name}`,
                    message: [pick(lang, WHAT[status]), m.days_left !== null && m.days_left <= URGENT_DAYS ? pick(lang, CALL) : ''].filter(Boolean).join('. '),
                });
            }
        } catch (error) {
            logger.error('refills.tell_failed', { error: error instanceof Error ? error.message : String(error) });
        }
    }
}
