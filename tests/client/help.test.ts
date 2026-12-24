import { describe, it, expect } from 'vitest';
import { saysNothing, saysOk } from '../../client/src/lib/helpWords';

describe('after a call for help', () => {
    it('ends only on a clear "I\'m OK"', () => {
        for (const said of ["I'm OK", 'i am fine', 'im all right i m alright', 'false alarm', 'it was a mistake']) expect(saysOk(said), said).toBe(true);
        for (const said of ["I'm not OK", "I'm fine but I fell", "I'm okay but my leg hurts", 'I fell', '']) expect(saysOk(said), said).toBe(false);
    });
    it('does not take a stray word for an answer', () => {
        for (const said of ['the', 'yes', 'uh', 'help me', 'rex help', 'I need help']) expect(saysNothing(said), said).toBe(true);
        for (const said of ['I fell', 'my leg hurts', 'I need a hand', "I can't get up"]) expect(saysNothing(said), said).toBe(false);
    });
});
