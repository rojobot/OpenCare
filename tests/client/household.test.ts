import { describe, it, expect } from 'vitest';
import type { BookEvent, DayBookData } from '../../client/src/lib/dayBook';
import { mergeHomes, namedIn, whoSaid, withoutName, type Home } from '../../client/src/lib/household';

const empty: DayBookData = { checkin: null, visit: null, messages: [], photos: [], routine: [], upcoming: [], allergies: [], medicines: [], vitals: [], notes: [], shopping: [], people: [], me: { name: '', address: null, phone: null }, lists: [], emergency: null };
const joan = { id: 'j', name: 'Joan', at: 0 }, ken = { id: 'k', name: 'Ken', at: 1 };
const event = (id: string, title: string, start_time: string): BookEvent => ({ id, title, category: 'visit', location: null, start_time });
const home = (owner: typeof joan, events: BookEvent[], data: Partial<DayBookData> = {}): Home => ({ owner, events, intakes: [], data: { ...empty, ...data } });

describe('mergeHomes', () => {
    it('puts names on what one of them has, and none on what both have', () => {
        const { events } = mergeHomes([
            home(joan, [event('1', 'Hairdresser', '2026-12-24T14:00:00'), event('2', 'Tom for lunch', '2026-12-24T12:00:00')]),
            home(ken, [event('3', 'tom for  lunch', '2026-12-24T12:00:00'), event('4', 'Tom for lunch', '2026-12-25T12:00:00')]),
        ]);
        expect(events.map((e) => [e.id, e.who?.name ?? 'both'])).toEqual([['2', 'both'], ['1', 'Joan'], ['4', 'Ken']]);
    });
    it('never merges shopping items, so that a tick reaches its own list', () => {
        const eggs = { name: 'Eggs', is_checked: false, added_by_name: null, created_at: '' };
        const { data } = mergeHomes([home(joan, [], { shopping: [{ ...eggs, id: 'a' }] }), home(ken, [], { shopping: [{ ...eggs, id: 'b' }] })]);
        expect(data.shopping.map((i) => [i.id, i.who?.id])).toEqual([['a', 'j'], ['b', 'k']]);
    });
    it('keeps health and lists out of the shared pages', () => {
        const { data } = mergeHomes([home(joan, [], { allergies: ['Penicillin'], lists: [{ id: 'l', title: 'x', items: [], updated_by_name: null, updated_at: '' }] }), home(ken, [])]);
        expect([data.allergies, data.medicines, data.lists, data.visit]).toEqual([[], [], [], null]);
    });
    it('leaves a tablet for one person as it was', () => {
        const one = home(joan, [event('1', 'Hairdresser', '2026-12-24T14:00:00')]);
        expect(mergeHomes([one]).events).toBe(one.events);
        expect(mergeHomes([one]).data).toBe(one.data);
    });
});

describe('names in a sentence', () => {
    it('finds the one person named, and nobody when it is both', () => {
        expect(["yes, Joan", "it's Ken", 'joan and ken', 'yes', 'can'].map((s) => namedIn(s, [joan, ken])?.name ?? null)).toEqual(['Joan', 'Ken', null, null, null]);
    });
    it('knows a name by its sound, but only when nothing else was said', () => {
        const who = (s: string) => whoSaid(s, [joan, ken])?.name ?? null;
        expect(['yes can', 'can', "it's can", 'john', 'yes john', 'yes, Joan did'].map(who)).toEqual(['Ken', 'Ken', 'Ken', 'Joan', 'Joan', 'Joan']);
        expect(['yes i can', 'i can', 'yes', '', 'joan and ken', 'the news at noon', 'can you turn it down', 'milk'].map(who)).toEqual(Array(8).fill(null));
        expect(whoSaid('marine a', [{ id: 'r', name: 'Marina', at: 0 }, ken])?.name).toBe('Marina');
        // Names that sound alike are never guessed.
        expect(whoSaid('can', [ken, { id: 'n', name: 'Connie', at: 1 }])).toBeNull();
    });
    it('leaves the rest of the sentence', () => {
        expect(['Ken I fell', "it's Ken", 'yes Ken', 'Ken'].map((s) => withoutName(s, ken))).toEqual(['I fell', '', 'yes', '']);
    });
});
