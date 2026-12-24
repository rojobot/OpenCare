import { describe, it, expect, vi } from 'vitest';

vi.mock('../../server/src/db', () => ({ query: vi.fn(), getClient: vi.fn(), default: {} }));
import { asTheirOwn, eitherName, namedIn, placeName, scopeOf } from '../../server/src/lib/tabletPeople';
import { answeredFor, claimVoice, markAnswered, touched, YIELD_MS } from '../../server/src/lib/tabletVoice';

const joan = { circle_id: 'j', first_name: 'Joan' }, ken = { circle_id: 'k', first_name: 'Ken' };

describe('a sentence on a shared tablet', () => {
    it('is for the person named', () => {
        expect(["what are Joan's pills", 'did Ken take his pills', 'Joan and Ken', 'what day is it'].map((s) => namedIn(s, [joan, ken])?.first_name ?? null)).toEqual(['Joan', 'Ken', null, null]);
        expect(namedIn('joan', [joan, { circle_id: 'x', first_name: 'Joan' }])).toBeNull();
    });
    it('becomes that person\'s own sentence', () => {
        expect(asTheirOwn("What are Joan's pills", joan)).toBe('What are my pills');
        expect(asTheirOwn("tick off Ken's morning pills", ken)).toBe('tick off my morning pills');
        expect(asTheirOwn('Has Joan taken my pills', joan)).toBe('have I taken my pills');
        expect(asTheirOwn('what is on for today for Ken', ken)).toBe('what is on for today');
    });
    it('asks for whom before anything is written, and answers questions for both', () => {
        expect(['I took my pills', 'tell Tom I love the soup', 'tick off breakfast'].map((s) => scopeOf(s, null, false))).toEqual(['one', 'one', 'one']);
        expect(scopeOf('remind me to ask the doctor about my knee', null, true)).toBe('one');
        expect(['have I taken my pills', "what's on today", "what's left"].map((s) => scopeOf(s, null, false))).toEqual(['each', 'each', 'each']);
        expect(scopeOf('which pills now', 'medications', false)).toBe('each');
        expect(['add milk to the list', 'hello', "I'm fine"].map((s) => scopeOf(s, null, false))).toEqual(['home', 'home', 'home']);
        expect(scopeOf('what day is it', 'datetime', false)).toBe('home');
    });
    it('names both in an alert, and the tablet when the family named it', () => {
        expect(eitherName(['Joan', 'Ken'], 'en')).toBe('Joan or Ken');
        expect([placeName('Bathroom'), placeName('Tablette'), placeName(undefined)]).toEqual(['Bathroom', null, null]);
    });
});

describe('several tablets', () => {
    it('lets one speak, and the same one again', () => {
        expect(claimVoice('h:dose 1', 'kitchen', ['kitchen', 'bedroom'], false, 1_000).speak).toBe(true);
        expect(claimVoice('h:dose 1', 'bedroom', ['kitchen', 'bedroom'], false, 1_200)).toEqual({ speak: false, wait: 0 });
        expect(claimVoice('h:dose 1', 'kitchen', ['kitchen', 'bedroom'], false, 1_300).speak).toBe(true);
        expect(claimVoice('h:dose 2', 'bedroom', ['kitchen', 'bedroom'], false, 1_400).speak).toBe(true);
    });
    it('lets the tablet touched last go first, but never leaves it silent', () => {
        touched('bedroom', 5_000);
        expect(claimVoice('t:dose', 'kitchen', ['kitchen', 'bedroom'], false, 6_000)).toEqual({ speak: false, wait: YIELD_MS });
        expect(claimVoice('t:dose', 'kitchen', ['kitchen', 'bedroom'], true, 9_000).speak).toBe(true);
        expect(claimVoice('t:two', 'kitchen', ['kitchen', 'bedroom'], false, 9_000).speak).toBe(false);
        expect(claimVoice('t:two', 'bedroom', ['kitchen', 'bedroom'], false, 9_100).speak).toBe(true);
        expect(claimVoice('t:two', 'kitchen', ['kitchen', 'bedroom'], true, 9_200).speak).toBe(false);
        // A tablet that is off does not count.
        expect(claimVoice('t:three', 'kitchen', ['kitchen'], false, 9_300).speak).toBe(true);
    });
    it('lets one answer to his name, and the next call go to either', () => {
        expect([claimVoice('n:name', 'a', ['a', 'b'], false, 0), claimVoice('n:name', 'b', ['a', 'b'], false, 100), claimVoice('n:name', 'b', ['a', 'b'], false, 5_000)].map((c) => c.speak)).toEqual([true, false, true]);
    });
    it('remembers what was answered, for its own circle', () => {
        markAnswered('c1', 'dose a', 1_000);
        expect([answeredFor('c1', 2_000), answeredFor('c2', 2_000), answeredFor('c1', 1_000 + 13 * 3_600_000)]).toEqual([['c1:dose a'], [], []]);
    });
});
