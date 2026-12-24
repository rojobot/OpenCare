import { useCallback, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { Ears } from '../../lib/ears';
import { speak } from '../../lib/speech';

/**
 * Something Rex says by himself, on a card: "Did you take your morning pills?". He then
 * listens for the answer, without his name and without a touch. The buttons on the card
 * always do the same.
 */
export interface Question {
    /** The card it belongs to. An answer never reaches another card. */
    key: string;
    text: string;
    /** Said when the answer was not clear. Without it this is news, not a question: said once. */
    unclear?: string;
    /** Does what was said; false when it is no answer; words when he has to ask something more first. */
    take: (text: string) => boolean | string;
}
export interface QuestionState { key: string; listening: boolean; heard: string }

const ANSWER_MS = 15_000;
/** Getting ready to hear can take a while the first time. Later than this, the question is said again. */
const STALE_MS = 8_000;
const TRIES = 2;
/** Meant for Rex, or a call for help, whatever the card asks. */
const FOR_REX = /\brex\b|\bhelp\b|\bfall?en\b|\bfell\b|\bpain\b|\bbreathe\b/i;

interface Options {
    ears: MutableRefObject<Ears | null>;
    hears: MutableRefObject<boolean>;
    /** Opens the microphone for the answer, if it was closed and is allowed. */
    openEars: () => void;
    /** Back to how it was before the question. */
    release: () => void;
}
interface Asked extends Question { tries: number; more: number; /** When the words had been said; 0 while he speaks. */ saidAt: number }

export function useQuestion({ ears, hears, openEars, release }: Options) {
    const [state, setState] = useState<QuestionState | null>(null);
    const current = useRef<Asked | null>(null);

    /** Forgets the question. The microphone stays as it is. */
    const drop = useCallback(() => { current.current = null; setState(null); }, []);
    const end = useCallback(() => { if (!current.current) return; drop(); release(); }, [drop, release]);

    const sayIt = useCallback(async (mine: Asked, text: string) => {
        mine.saidAt = 0;
        ears.current?.setMode('off');
        setState({ key: mine.key, listening: false, heard: '' });
        await speak(text);
        if (current.current !== mine) return;
        mine.saidAt = Date.now();
        if (!hears.current) return;
        ears.current?.setMode('ask', ANSWER_MS);
        setState({ key: mine.key, listening: true, heard: '' });
    }, [ears, hears]);

    /** Called when he can hear: the question may have been said already. */
    const listen = useCallback(() => {
        const mine = current.current;
        if (!mine || !mine.saidAt) return;
        if (Date.now() - mine.saidAt > STALE_MS) { void sayIt(mine, mine.text); return; }
        ears.current?.setMode('ask', ANSWER_MS);
        setState({ key: mine.key, listening: true, heard: '' });
    }, [ears, sayIt]);

    const ask = useCallback((question: Question) => {
        const mine: Asked = { ...question, tries: 1, more: 0, saidAt: 0 };
        current.current = mine;
        void sayIt(mine, mine.text);
        openEars();
    }, [openEars, sayIt]);

    /** False: not an answer, but something for Rex himself. The question is then over. */
    const onText = useCallback((text: string): boolean => {
        const mine = current.current;
        if (!mine) return false;
        const taken = mine.take(text);
        if (typeof taken === 'string') {
            // "Who said yes?" is asked twice at most.
            if (current.current === mine && mine.more < TRIES) { mine.more += 1; void sayIt(mine, taken); } else end();
            return true;
        }
        if (taken) { if (current.current === mine) end(); return true; }
        if (FOR_REX.test(text)) { drop(); return false; }
        if (mine.unclear && mine.tries < TRIES) { mine.tries += 1; void sayIt(mine, mine.unclear); } else end();
        return true;
    }, [drop, end, sayIt]);

    const onSilence = useCallback(() => {
        const mine = current.current;
        if (!mine) return;
        // Silence is no answer. Asked twice, then only the buttons are left.
        if (mine.unclear && mine.tries < TRIES) { mine.tries += 1; void sayIt(mine, mine.text); } else end();
    }, [end, sayIt]);

    const onPartial = useCallback((heard: string) => setState((s) => (s?.listening ? { ...s, heard } : s)), []);
    /** He cannot hear any more: the card must not say that he does. */
    const deaf = useCallback(() => setState((s) => (s ? { ...s, listening: false } : s)), []);
    const active = useCallback(() => current.current !== null, []);
    const keyNow = useCallback(() => current.current?.key ?? null, []);

    return useMemo(() => ({ state, ask, listen, onText, onSilence, onPartial, deaf, active, keyNow, drop, end }),
        [state, ask, listen, onText, onSilence, onPartial, deaf, active, keyNow, drop, end]);
}
