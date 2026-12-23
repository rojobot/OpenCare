import { describe, expect, it } from 'vitest';
import { clinicianOf, isSection, refillsToAsk, RESIDENT_SECTIONS } from '../../server/src/lib/doctorVisits';
import { deviceName } from '../../server/src/lib/sessions';
import { answerIntent, detectIntent, doctorQuestion, wantsDoctorQuestions } from '../../server/src/lib/companionAnswers';
import type { MedicineRefill } from '../../server/src/lib/refills';

const NOW = new Date(2026, 5, 1, 9);
const VISIT = new Date(2026, 5, 4, 9);
const medicine = (patch: Partial<MedicineRefill>): MedicineRefill =>
    ({ id: 'm', name: 'Example', dosage: null, refills_left: null, prescription_ends: null, days_left: null, ...patch }) as MedicineRefill;

describe('doctor visits', () => {
    it('reads the clinician as the family wrote it', () => {
        expect(clinicianOf('Doctor: Dr. Example')).toBe('Dr. Example');
        expect(clinicianOf('Dr. Example, knee')).toBe('Dr. Example, knee');
    });
    it('raises a medicine with no refills, or one that ends before the visit after next', () => {
        const ask = (patch: Partial<MedicineRefill>) => refillsToAsk([medicine(patch)], VISIT, 90, NOW).length;
        expect(ask({ refills_left: 0 })).toBe(1);
        expect(ask({ prescription_ends: '2026-07-01' })).toBe(1);
        expect(ask({ prescription_ends: '2027-07-01' })).toBe(0);
        expect(ask({ refills_left: 1, days_left: 30 })).toBe(1);
        expect(ask({ refills_left: 5, days_left: 30 })).toBe(0);
        // Nothing known is not an alarm.
        expect(ask({})).toBe(0);
    });
    it('lets the resident hold back their own things, never the medicines', () => {
        expect(RESIDENT_SECTIONS.every(isSection)).toBe(true);
        expect(RESIDENT_SECTIONS).not.toContain('medicines');
        expect(isSection('allergies')).toBe(false);
    });
    it('keeps a question for the doctor in their own words', () => {
        expect(doctorQuestion('Remind me to ask the doctor about my knee.')).toBe('my knee');
        expect(doctorQuestion('Rappelle-moi de demander au médecin pour mon genou')).toBe('mon genou');
        expect(doctorQuestion('When do I see the doctor?')).toBeNull();
        expect(doctorQuestion('Remind me to ask Anna about lunch')).toBeNull();
        expect(wantsDoctorQuestions('What should I ask the doctor?')).toBe(true);
        expect(wantsDoctorQuestions('What time is it?')).toBe(false);
    });
});

describe("who's around", () => {
    it('names the kind of device and nothing more', () => {
        expect(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36')).toBe('Chrome, Windows');
        expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Mobile Safari/604.1')).toBe('Safari, iPhone');
        expect(deviceName(undefined)).toBe('');
    });
    it('tells the resident who can see the day, by first name', () => {
        expect(detectIntent('Who can see my day?')).toBe('privacy');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const facts = { members: [{ name: 'Anna Example' }, { name: 'Tom Example' }] } as any;
        expect(answerIntent('privacy', facts, 'en', NOW)).toBe('Anna and Tom can see your day and your list.');
    });
});
