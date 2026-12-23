import { describe, it, expect } from 'vitest';
import { afterName, hearName } from '../../client/src/lib/ears';
import { yesOrNo } from '../../client/src/lib/dayBook';
import { answerOf } from '../../server/src/lib/rexWords';

const words = (text: string, conf = 1) => text.split(' ').map((word) => ({ word, conf }));

describe('hearName', () => {
    it('answers to his name at the start of a sentence, and to a call for help anywhere', () => {
        expect(['rex', 'hey rex', 'rex [unk]', 'rex help', 'rex help me', '[unk] rex help'].map((t) => hearName(words(t)))).toEqual(['name', 'name', 'name', 'help', 'help', 'help']);
    });
    it('ignores talk about him, talk without him, and doubtful words', () => {
        expect(['[unk]', 'help', 'help me', '[unk] rex', '[unk] help me'].map((t) => hearName(words(t)))).toEqual([null, null, null, null, null]);
        expect(hearName(words('rex help', 0.4))).toBeNull();
    });
});

describe('afterName', () => {
    it('gives the sentence after his name, or null when his name was not there', () => {
        expect(['rex what day is it', 'hey rex call tom', 'rex', 'wrecks what day is it', 'what day is it', 'next week we go'].map(afterName)).toEqual(['what day is it', 'call tom', '', 'what day is it', null, null]);
    });
});

describe('yesOrNo', () => {
    it('agrees with the server about what a clear yes is', () => {
        for (const said of ['Yes', 'yes please', 'please do', 'Rex, yes', 'no', 'not yet', "don't", 'never mind', 'maybe', 'yes but later', 'I think so', 'OK', '', "that's right", 'yeah', 'yes no']) {
            expect(yesOrNo(said) ?? 'unclear', said).toBe(answerOf(said));
        }
    });
});
