import { describe, it, expect } from 'vitest';
import { doseAnswer } from '../../client/src/lib/doseAnswer';

const all = (said: string[]) => [...new Set(said.map((s) => doseAnswer(s)))];

describe('doseAnswer', () => {
    it('takes a short, clear yes', () => {
        const said = ['yes', 'Yes, I did', 'yeah', 'yes please', 'I did', 'I have', 'yes i have', 'I already took them', 'I just took them', 'rex yes', "yes I've taken them", 'I took my pills', 'yes i took my morning pills', 'all done', 'I have taken them'];
        for (const s of said) expect(doseAnswer(s), s).toBe('yes');
    });
    it('never ticks off after no, not yet or later', () => {
        for (const s of ['no', 'no not yet', 'not yet', "I haven't", "yes I haven't taken them", "I didn't take them", 'no i have not taken them', 'later', 'in a minute', 'i forgot', "i won't"]) expect(doseAnswer(s), s).toBe('no');
    });
    it('keeps "I don\'t remember" apart from no', () => {
        expect(all(["I don't know", "I can't remember", 'i do not remember', 'not sure', 'I think so', 'maybe', 'yes i think so', "i'm not sure"])).toEqual(['unsure']);
    });
    it('asks again about anything else', () => {
        for (const s of ['', 'the news at six', 'I have a headache', 'I took a fall', 'yes but only half', 'i took some of them', 'i took them yesterday', 'no i already took them', 'he took them', 'what pills', 'ok', 'will you take them']) expect(doseAnswer(s), s).toBeNull();
    });
});
