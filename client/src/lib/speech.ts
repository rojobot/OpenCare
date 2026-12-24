import { intlLocale } from '../i18n/format';

/**
 * Reading out loud with the tablet's own voice, for everything on the resident's
 * screen. Listeners are told while it speaks, so that Rex never hears himself.
 */
interface Manner { slow: boolean; volume: number }
let manner: Manner = { slow: false, volume: 1 };
/** Set by the screen: the family's speed, and softer when whispering at night. */
export const setManner = (next: Partial<Manner>): void => { manner = { ...manner, ...next }; };

type Listener = (speaking: boolean) => void;
const listeners = new Set<Listener>();
export const onSpeaking = (listener: Listener): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

let current = 0;
/** Resolves when the words have been said. Some Android voices never report the end: then after the time they need. */
export function speak(text: string, loud = false): Promise<void> {
    const said = say(text, loud);
    last = said;
    return said;
}
let last: Promise<void> = Promise.resolve();
/** Waits for what is being said, so that a question does not cut off "I have ticked them off". */
export async function whenQuiet(): Promise<void> {
    for (let now = last; ; now = last) { await now; if (now === last) return; }
}
function say(text: string, loud: boolean): Promise<void> {
    const mine = ++current;
    const finish = (resolve: () => void) => () => {
        if (mine === current) { current += 1; listeners.forEach((l) => l(false)); }
        resolve();
    };
    return new Promise((resolve) => {
        const done = finish(resolve);
        if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) { resolve(); return; }
        try {
            window.speechSynthesis.cancel();
            const words = new SpeechSynthesisUtterance(text);
            words.lang = intlLocale();
            words.rate = manner.slow ? 0.75 : 0.9;
            words.volume = loud ? 1 : manner.volume;
            const limit = setTimeout(done, 3000 + text.length * (manner.slow ? 130 : 105));
            words.onend = words.onerror = () => { clearTimeout(limit); done(); };
            listeners.forEach((l) => l(true));
            window.speechSynthesis.speak(words);
        } catch { done(); /* no voice on this device: the words stay on the screen */ }
    });
}
export const hush = (): void => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
};
