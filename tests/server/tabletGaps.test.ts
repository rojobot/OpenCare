import { describe, it, expect } from 'vitest';
import { cleanInfoList } from '../../server/src/lib/infoLists';
import { peopleForTablet } from '../../server/src/lib/dayBook';
import { cleanWatch, inQuietHours } from '../../server/src/lib/dayWatch';
import { answerIntent, detectIntent, type CompanionFactsInput } from '../../server/src/lib/companionAnswers';

describe('information lists', () => {
    it('trims, drops empty lines and shows on the tablet unless told not to', () => {
        expect(cleanInfoList({ title: ' Bin days ', items: [{ text: ' Blue bin ', date: '2026-12-29' }, { text: '', detail: ' ' }] }))
            .toEqual({ title: 'Bin days', on_tablet: true, items: [{ text: 'Blue bin', detail: '', date: '2026-12-29' }] });
        expect(cleanInfoList({ title: 'x', on_tablet: false, items: [] })?.on_tablet).toBe(false);
    });
    it('refuses instead of cutting', () => {
        for (const bad of [null, {}, { title: '', items: [] }, { title: 'x'.repeat(61), items: [] }, { title: 'x', items: 'y' }, { title: 'x', items: [{ detail: 'no text' }] },
            { title: 'x', items: [{ text: 'y'.repeat(201) }] }, { title: 'x', items: [{ text: 'y', date: '29/12/2026' }] }, { title: 'x', items: Array(61).fill({ text: 'y' }) }]) {
            expect(cleanInfoList(bad)).toBeNull();
        }
    });
});

describe('people on the tablet', () => {
    const member = (id: string, name: string, phone: string | null = null) => ({ id, name, email: `${id}@example.com`, avatar_url: `photo-${id}`, phone });
    const contact = (id: string, name: string, patch: object = {}) => ({ id, name, email: null, category: 'family', phone: '555-0100', organization: null, photo: null, tablet_place: null, ...patch });

    it('puts chosen people first, in the family order, then those with a number', () => {
        const list = peopleForTablet([member('m1', 'Anna Smith')], [contact('c1', 'Ken Example'), contact('c2', 'Sarah Smith', { tablet_place: 2 }), contact('c3', 'Tom Smith', { tablet_place: 1 })]);
        expect(list.map((p) => p.name)).toEqual(['Tom Smith', 'Sarah Smith', 'Ken Example', 'Anna Smith']);
        expect(list.map((p) => p.first)).toEqual([true, true, false, false]);
    });
    it('shows one card for somebody with an account and a contact, with the best of both', () => {
        const list = peopleForTablet([member('m1', 'Anna Smith', '555-0199')], [contact('c1', 'anna smith', { phone: null })]);
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ id: 'c1', phone: '555-0199', avatar_url: 'photo-m1' });
        expect(list[0]).not.toHaveProperty('email');
    });
    it('keeps somebody off the tablet, account included', () => {
        expect(peopleForTablet([member('m1', 'Anna Smith')], [contact('c1', 'Anna Smith', { tablet_place: 0 })])).toEqual([]);
    });
    it('leaves out a contact with nothing to show', () => {
        expect(peopleForTablet([], [contact('c1', 'Nobody', { phone: '' })])).toEqual([]);
    });
});

describe('a tablet out of reach', () => {
    it('is not told in its quiet hours', () => {
        const at = (time: string) => new Date(`2026-12-23T${time}:00`);
        expect(inQuietHours(at('22:00'), null)).toBe(true);
        expect(inQuietHours(at('06:59'), {})).toBe(true);
        expect(inQuietHours(at('07:00'), {})).toBe(false);
        expect(inQuietHours(at('13:30'), { quietStart: '13:00', quietEnd: '14:00' })).toBe(true);
    });
    it('is a setting like the others', () => {
        expect(cleanWatch({ tablet_alerts: true })).toEqual({ tablet_alerts: true });
        expect(cleanWatch({ tablet_alerts: 1 })).toBeNull();
    });
});

describe('Rex and tomorrow', () => {
    it('hears tomorrow, and not the morning', () => {
        for (const q of ['Who is coming tomorrow?', 'What is happening tomorrow?', 'Do I have a doctor appointment tomorrow?', 'Qui vient demain ?', '¿Quién viene mañana?', 'Wer kommt morgen?']) expect(detectIntent(q)).toBe('tomorrow');
        expect(detectIntent('¿Quién viene hoy por la mañana?')).toBe('visitors');
        expect(detectIntent('Wer kommt heute Morgen?')).toBe('visitors');
        expect(detectIntent('What pills do I take tomorrow?')).toBe('medications');
        expect(detectIntent('I need help tomorrow')).toBe('help');
        expect(detectIntent('Tomorrow is my birthday')).toBeNull();
    });
    it('answers from the calendar, without notes and dinners', () => {
        const facts = { recipientFirstName: 'Joan', medications: { due_now: [], done: [], next_due_at: null }, events_today: [], visits_today: [], contacts_key: [], heatwave: null } as CompanionFactsInput;
        const event = (title: string, time: string, location: string | null = null) => ({ title, category: 'visit', location, start_time: `2026-12-24T${time}:00` });
        expect(answerIntent('tomorrow', { ...facts, events_tomorrow: [event('Tom for lunch', '12:00', 'At home'), event('Dinner: soup', '18:00')] }, 'en').replace(/\s/g, ' ')).toBe('Tomorrow: Tom for lunch at 12:00 PM, At home.');
        expect(answerIntent('tomorrow', facts, 'en')).toBe('Nothing is planned for tomorrow.');
    });
});
