import { describe, it, expect } from 'vitest';
import { buildMyDay, clothing, isQuiet, nextThing, packPages, pageOf, partOfDay, pillPeriod, readTitle, withPending, type BookIntake } from '../../client/src/lib/dayBook';

const at = (time: string) => new Date(`2026-12-23T${time}:00`);
const dose = (id: string, time: string, status: BookIntake['status'] = 'pending', confirmed: string | null = null): BookIntake => ({
    id, due_at: `2026-12-23T${time}:00`, status, confirmed_at: confirmed ? `2026-12-23T${confirmed}:00` : null, medication_name: `Example ${id}`, dosage: null,
});
const stateAt = (time: string, intake = dose('a', '09:00')) => buildMyDay([intake], [], at(time))[0].state;

describe('buildMyDay', () => {
    it('puts pills due together on one line, in time order, with untimed items last', () => {
        const items = buildMyDay([dose('a', '18:00'), dose('b', '09:00'), dose('c', '09:00')],
            [{ id: 'r1', title: 'Walk', time: null, done_at: null }, { id: 'r2', title: 'Lunch', time: '12:30', done_at: null }], at('07:00'));
        expect(items.map((i) => i.title ?? `${i.period}:${i.intakes.length}`)).toEqual(['morning:2', 'Lunch', 'evening:1', 'Walk']);
    });

    it('follows a dose from early to due, late, and too late to take without asking', () => {
        expect(stateAt('08:29')).toBe('todo');
        expect(stateAt('08:30')).toBe('due');
        expect(stateAt('10:00')).toBe('due');
        expect(stateAt('10:01')).toBe('late');
        expect(stateAt('13:00')).toBe('late');
        expect(stateAt('13:01')).toBe('missed');
        expect(stateAt('09:05', dose('a', '09:00', 'missed'))).toBe('missed');
    });

    it('is done only when every pill of the group is', () => {
        const group = [dose('a', '09:00', 'taken', '09:04'), dose('b', '09:00')];
        expect(buildMyDay(group, [], at('09:10'))[0].state).toBe('due');
        const done = buildMyDay([group[0], dose('b', '09:00', 'taken', '09:06')], [], at('09:10'))[0];
        expect(done).toMatchObject({ state: 'done', doneAt: '2026-12-23T09:06:00' });
    });
});

describe('nextThing', () => {
    const event = (id: string, title: string, start: string, end: string | null = null) =>
        ({ id, title, category: 'visit', location: null, start_time: `2026-12-23T${start}:00`, end_time: end ? `2026-12-23T${end}:00` : null });

    it('puts a late item before a nearer appointment', () => {
        const next = nextThing(buildMyDay([dose('a', '09:00')], [], at('10:30')), [event('e', 'Eye clinic', '10:45')], at('10:30'));
        expect(next).toMatchObject({ word: 'late', item: { key: 'pills-2026-12-23T09:00:00' } });
    });
    it('says Next, Soon and Now for the same appointment', () => {
        const events = [event('e', 'Eye clinic', '14:00', '15:00')];
        expect(nextThing([], events, at('12:00'))?.word).toBe('next');
        expect(nextThing([], events, at('13:00'))?.word).toBe('soon');
        expect(nextThing([], events, at('14:30'))?.word).toBe('now');
        expect(nextThing([], events, at('15:01'))).toBeNull();
    });
    it('never offers a missed dose or a note as the next thing', () => {
        expect(nextThing(buildMyDay([dose('a', '09:00')], [], at('14:00')), [event('n', 'Note: no post today', '15:00')], at('14:00'))).toBeNull();
    });
});

describe('readTitle', () => {
    it.each([['Note: Hairdresser cancelled', 'note'], ['NOTE : x', 'note'], [' Message: Call Anna', 'message'], ['msg: x', 'message'], ['dinner–Fish pie', 'dinner'], ['Souper : tourtière', 'dinner']])('%s', (title, kind) => {
        expect(readTitle(title).kind).toBe(kind);
    });
    it.each(['Note buy milk', 'Notes: x', 'A note: x', 'Notary visit'])('leaves "%s" an appointment', (title) => {
        expect(readTitle(title)).toEqual({ kind: null, text: title });
    });
});

describe('times and pages', () => {
    it('runs quiet hours over midnight', () => {
        expect(isQuiet(at('21:00'), '21:00', '07:00')).toBe(true);
        expect(isQuiet(at('03:00'), '21:00', '07:00')).toBe(true);
        expect(isQuiet(at('07:00'), '21:00', '07:00')).toBe(false);
        expect(isQuiet(at('12:00'), '13:00', '14:00')).toBe(false);
        expect(isQuiet(at('12:00'), '08:00', '08:00')).toBe(false);
    });
    it('names the parts of the day', () => {
        expect([5, 12, 17, 21, 2].map(partOfDay)).toEqual(['morning', 'afternoon', 'evening', 'night', 'night']);
        expect([8, 12, 18, 21].map(pillPeriod)).toEqual(['morning', 'midday', 'evening', 'bedtime']);
    });
    it('shows every item on some page', () => {
        const items = Array.from({ length: 11 }, (_, i) => i);
        expect(pageOf(items.slice(0, 5), 5, 0)).toEqual({ shown: [0, 1, 2, 3, 4], pages: 1, page: 0 });
        expect([0, 1, 2].flatMap((p) => pageOf(items, 5, p).shown)).toEqual(items);
        expect(pageOf(items, 5, 3).page).toBe(0);
    });
    it('fills pages by height and drops nothing', () => {
        const cost = (n: number) => n;
        expect(packPages([50, 50, 50], cost, 150, 100)).toEqual([[50, 50, 50]]);
        expect(packPages([50, 50, 50, 50], cost, 150, 100)).toEqual([[50, 50], [50, 50]]);
        expect(packPages([500, 50], cost, 150, 100)).toEqual([[500], [50]]);
        expect(packPages([], cost, 150, 100)).toEqual([]);
    });
});

describe('withPending', () => {
    it('shows ticks made without internet, and ticks taken off', () => {
        const day = withPending([dose('a', '09:00'), dose('b', '09:00', 'taken', '09:01')], [{ id: 'r', title: 'Walk', time: null, done_at: null }],
            { intakes: { a: '2026-12-23T09:05:00', b: null }, routine: { r: '2026-12-23T09:10:00' } });
        expect(day.intakes.map((i) => [i.status, i.confirmed_at])).toEqual([['taken', '2026-12-23T09:05:00'], ['pending', null]]);
        expect(day.routine[0].done_at).toBe('2026-12-23T09:10:00');
    });
});

describe('clothing', () => {
    it('goes by how it feels, and warns of ice before rain', () => {
        expect([-10, 3, 12, 20, 27, 28].map((c) => clothing(c, 0).wear)).toEqual(['veryCold', 'cold', 'cool', 'mild', 'warm', 'hot']);
        expect([0, 45, 61, 80, 66, 73, 86, 95].map((code) => clothing(10, code).also)).toEqual([null, null, 'umbrella', 'umbrella', 'slippery', 'slippery', 'slippery', 'umbrella']);
    });
});

describe('pages with a button of their own', () => {
    it('keeps the full number of rows on each page', () => {
        expect(pageOf([1, 2, 3], 2, 0, 2)).toEqual({ shown: [1, 2], pages: 2, page: 0 });
        expect(pageOf([1, 2, 3], 1, 2, 1).shown).toEqual([3]);
    });
});
