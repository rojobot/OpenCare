import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Ears, type EarsMode, type EarsProblem } from '../../lib/ears';
import { hush, onSpeaking, setManner, speak } from '../../lib/speech';

/**
 * A conversation with Rex: his name or the Talk button, a sentence, an answer in words
 * and out loud. The server decides what a sentence means and does it (lib/rex there);
 * anything it wants to do outside the tablet comes back as a question for yes or no.
 */
export interface RexCall { id: string; name: string; phone: string }
interface Answer { reply: string; source?: string; pending?: string; emergency?: boolean; call?: RexCall }
export interface RexState {
    /** idle: no conversation on the screen. loading: fetching what he listens with. */
    phase: 'idle' | 'loading' | 'listening' | 'thinking' | 'answer';
    heard: string;
    reply: string;
    pending: string | null;
    call: RexCall | null;
    /** With an answer on the screen: busy while he speaks, then open for the next sentence, then shut until a touch. */
    ears: 'busy' | 'open' | 'shut';
}
const IDLE: RexState = { phase: 'idle', heard: '', reply: '', pending: null, call: null, ears: 'busy' };

const ANSWER_MS = 10_000;
/** Long enough to think of the next question. */
const FOLLOW_UP_MS = 15_000;
/** After his name alone. */
const NAME_MS = 8_000;
const READ_MS = 12_000;
const OK_AFTER_HELP_MS = 60_000;
const RETRY_HELP_MS = 10_000;
const RETRY_EARS_MS = 60_000;
const LOAD_MS = 4 * 60_000;
const MAX_TURNS = 8;

export interface RexOptions {
    /** The screen is in English, the only language he understands. */
    able: boolean;
    /** The family chose that he listens for his name. Otherwise the microphone is on only during a conversation. */
    byName: boolean;
    /** Quiet hours, with the sleeping page showing. */
    night: boolean;
    nightHelp: boolean;
    slow: boolean;
    /** Another window needs the screen or the microphone. */
    paused: boolean;
    /** Answered on the tablet itself, such as the weather; null when it is not for here. */
    answerHere: (text: string) => string | null;
    emergencyWords: string;
    /** After something changed on the server. */
    onDone: () => void;
}

export function useRex(options: RexOptions) {
    const { t } = useTranslation('daybook');
    const { able, byName, night, nightHelp, slow, paused } = options;
    // The Talk button was touched: the ears stay on until the conversation closes.
    const [called, setCalled] = useState(false);
    const on = able && (byName || called);
    /** What to do once he can hear, when Talk was touched before that. */
    const start = useRef<{ whisper: boolean } | null>(null);
    const latest = useRef(options);
    latest.current = options;
    const [state, setState] = useState<RexState>(IDLE);
    const [emergency, setEmergency] = useState<{ told: boolean } | null>(null);
    const [problem, setProblem] = useState<EarsProblem | null>(null);
    const [ready, setReady] = useState(false);
    const ears = useRef<Ears | null>(null);
    const hears = useRef(false);
    const turns = useRef<{ role: 'user' | 'assistant'; content: string }[]>([]);
    const now = useRef(state);
    now.current = state;
    const inEmergency = useRef(false);
    /** Whether the call for help really went out. */
    const helped = useRef(false);
    /** Raised whenever a conversation starts, ends or is overtaken: a late answer is then dropped. */
    const round = useRef(0);
    const missed = useRef(0);
    /** Started by a touch, so somebody is there. His name may only have been the television. */
    const touched = useRef(false);
    const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    /** A question on the screen that takes an answer by voice (a dose, "Are you all right?"). */
    const card = useRef<((text: string) => boolean) | null>(null);

    const waiting = useCallback((): EarsMode => (latest.current.paused || !latest.current.byName ? 'off' : latest.current.night ? (latest.current.nightHelp ? 'night' : 'off') : 'name'), []);
    const rest = useCallback(() => ears.current?.setMode(waiting()), [waiting]);

    const close = useCallback(() => {
        round.current += 1;
        clearTimeout(closing.current);
        hush();
        turns.current = [];
        missed.current = 0;
        setManner({ volume: 1 });
        setState(IDLE);
        start.current = null;
        if (!inEmergency.current) { rest(); setCalled(false); }
    }, [rest]);

    const listen = useCallback((ms: number) => { ears.current?.setMode('ask', ms); }, []);

    /** Shows and says the answer, then listens for what comes next. */
    const answer = useCallback(async (words: Answer, silent = false) => {
        const mine = round.current;
        setState((s) => ({ ...s, phase: 'answer', reply: words.reply, pending: words.pending ?? null, call: words.call ?? null, ears: 'busy' }));
        turns.current = [...turns.current, { role: 'assistant' as const, content: words.reply }].slice(-MAX_TURNS);
        ears.current?.setMode('off');
        if (!silent) await speak(words.reply);
        if (mine !== round.current) return;
        // The screen says that he listens only when he really does.
        setState((s) => ({ ...s, ears: hears.current ? 'open' : 'shut' }));
        listen(words.pending ? ANSWER_MS : FOLLOW_UP_MS);
    }, [listen]);

    const raise = useCallback(async (how: 'voice' | 'night' | null) => {
        round.current += 1;
        clearTimeout(closing.current);
        inEmergency.current = true;
        helped.current = how === null;
        setState(IDLE);
        setManner({ volume: 1 });
        setEmergency({ told: how === null });
        ears.current?.setMode('off');
        const words = latest.current.emergencyWords;
        if (how) {
            const send = () => {
                api.post('/api/kiosk/status', { kind: 'help', how })
                    .then(() => { helped.current = true; setEmergency((e) => e && { told: true }); })
                    .catch(() => { if (inEmergency.current) setTimeout(() => { if (inEmergency.current) send(); }, RETRY_HELP_MS); });
            };
            send();
        }
        await speak(words, true);
        if (inEmergency.current) listen(OK_AFTER_HELP_MS);
    }, [listen]);

    /** Never takes the alert back: the family hear that the resident says they are OK, and still check. */
    const imOk = useCallback(() => {
        inEmergency.current = false;
        const told = helped.current;
        setEmergency(null);
        if (told) api.post('/api/kiosk/status', { kind: 'safe' }).catch(() => undefined);
        void speak(t(told ? 'daybook:rex.okThen' : 'daybook:rex.okUntold'), true).then(() => { rest(); setCalled(false); });
    }, [rest, t]);

    /** One sentence, by voice or touch. `loose`: heard in the room after his name, perhaps not meant for him. */
    const handle = useCallback(async (text: string, voice: boolean, loose = false) => {
        const mine = ++round.current;
        clearTimeout(closing.current);
        const { pending } = now.current;
        const said = text.trim();
        ears.current?.setMode('off');
        if (/^(stop|be quiet|quiet|that s all|that's all|never mind|nevermind|go away|goodbye|bye)( rex)?$/i.test(said) && !pending) { close(); return; }
        if (/^((can you )?(say|repeat) (that|it)( again)?|repeat|pardon( me)?|sorry|what did you say)( please)?$/i.test(said) && now.current.reply) {
            await answer({ reply: now.current.reply, pending: pending ?? undefined, call: now.current.call ?? undefined });
            return;
        }
        setState((s) => ({ ...s, phase: 'thinking', heard: said, call: null }));
        turns.current = [...turns.current, { role: 'user' as const, content: said }].slice(-MAX_TURNS);
        const here = pending ? null : latest.current.answerHere(said);
        if (here) { await answer({ reply: here }); return; }
        try {
            const res = await api.post<{ data?: Answer }>('/api/companion/message', { messages: turns.current, voice, pending });
            if (mine !== round.current || !res.data?.reply) return;
            if (res.data.emergency) { void raise(null); return; }
            // Not understood, and maybe not meant for Rex: ask on the screen, not out loud.
            if (loose && res.data.source === 'fallback') { await answer({ reply: t('daybook:rex.called') }, true); return; }
            await answer(res.data);
            if (pending || res.data.pending === undefined) latest.current.onDone();
        } catch {
            // No connection: a call for help must still show what to do, and keep trying.
            if (/^(hey )?(rex )?(help|help me|i need help)$|\bfallen\b|\bi fell\b|\bchest\b|\bbreathe\b|\bambulance\b/i.test(said)) { void raise('voice'); return; }
            if (mine === round.current) await answer({ reply: t('daybook:rex.offline') });
        }
    }, [answer, close, raise, t]);

    const onSilence = useCallback(() => {
        if (card.current) { card.current = null; rest(); return; }
        if (inEmergency.current) { rest(); return; }
        if (now.current.phase === 'idle') { rest(); return; }
        // A question is asked twice. Then no answer means no.
        if (now.current.pending && missed.current === 0) {
            missed.current = 1;
            void answer({ reply: now.current.reply, pending: now.current.pending });
            return;
        }
        if (now.current.pending) {
            missed.current = 0;
            void handle('no', true);
            return;
        }
        rest();
        // Never just gone after a touch: the card says that he stopped, and offers another try.
        const nothing = now.current.phase === 'listening';
        const stay = !nothing || touched.current;
        setState((s) => ({ ...s, phase: 'answer', ears: 'shut', reply: nothing ? t('daybook:rex.nothing') : s.reply }));
        const mine = round.current;
        closing.current = setTimeout(() => { if (mine === round.current) close(); }, stay ? READ_MS : 0);
    }, [answer, close, handle, rest, t]);

    /** The Talk button, or his name said alone. */
    const talk = useCallback((whisper = false, byTouch = true) => {
        round.current += 1;
        clearTimeout(closing.current);
        hush();
        card.current = null;
        missed.current = 0;
        touched.current = byTouch;
        setManner({ volume: whisper ? 0.35 : 1 });
        if (!hears.current) {
            start.current = { whisper };
            setState({ ...IDLE, phase: 'loading' });
            setCalled(true);
            closing.current = setTimeout(close, LOAD_MS);
            return;
        }
        setState({ ...IDLE, phase: 'listening' });
        beep();
        listen(byTouch ? FOLLOW_UP_MS : NAME_MS);
    }, [close, listen]);

    const onText = useCallback((text: string) => {
        missed.current = 0;
        if (inEmergency.current) {
            if (/\b(i m|i'm|i am) (ok|okay|fine|all right|alright)\b|\b(cancel|false alarm|mistake)\b/i.test(text)) imOk();
            else listen(OK_AFTER_HELP_MS);
            return;
        }
        const open = card.current;
        if (open) {
            card.current = null;
            if (open(text)) { rest(); return; }
            // Not an answer to the card: only a sentence for Rex himself goes further.
            if (!/\brex\b|\bhelp\b|\bfall?en\b|\bfell\b|\bpain\b|\bbreathe\b/i.test(text)) { rest(); return; }
        }
        void handle(text, true);
    }, [handle, imOk, listen, rest]);

    const events = useRef({ onText, onSilence, handle, raise, talk, close });
    events.current = { onText, onSilence, handle, raise, talk, close };

    useEffect(() => {
        if (!on) return;
        let gone = false;
        let retry: ReturnType<typeof setTimeout> | undefined;
        const begin = () => {
            const mine = new Ears({
                onName: (words) => { if (words) { void events.current.handle(words, true, true); } else events.current.talk(false, false); },
                onHelp: () => { if (!inEmergency.current) void events.current.raise(latest.current.night ? 'night' : 'voice'); },
                onText: (text) => events.current.onText(text),
                onPartial: (text) => setState((s) => (s.phase === 'listening' || s.phase === 'answer' ? { ...s, heard: text } : s)),
                onSilence: () => events.current.onSilence(),
                onProblem: (why) => {
                    if (gone) return;
                    setProblem(why);
                    setReady(false);
                    hears.current = false;
                    setState((s) => (s.ears === 'open' ? { ...s, ears: 'shut' } : s));
                    if (start.current) {
                        start.current = null;
                        setState({ ...IDLE, phase: 'answer', reply: t(why === 'denied' ? 'daybook:rex.denied' : 'daybook:rex.cannotHear') });
                        clearTimeout(closing.current);
                        closing.current = setTimeout(() => events.current.close(), 2 * READ_MS);
                    }
                    if (!latest.current.byName) return;
                    if (why === 'failed') retry = setTimeout(begin, RETRY_EARS_MS);
                },
            });
            ears.current = mine;
            mine.setMode(waiting());
            void mine.start().then((works) => {
                if (!works || gone || ears.current !== mine) return;
                setProblem(null);
                setReady(true);
                hears.current = true;
                const first = start.current;
                start.current = null;
                if (first) events.current.talk(first.whisper);
            });
        };
        begin();
        const unhook = onSpeaking((speaking) => ears.current?.mute(speaking));
        return () => { gone = true; clearTimeout(retry); unhook(); ears.current?.stop(); ears.current = null; hears.current = false; setReady(false); setProblem(null); };
    }, [on, waiting, t]);

    useEffect(() => { setManner({ slow }); }, [slow]);
    // The base state follows the hour and the other windows, but never cuts a conversation short.
    useEffect(() => {
        if (paused) { round.current += 1; clearTimeout(closing.current); start.current = null; setState(IDLE); if (!inEmergency.current) setCalled(false); }
        if (now.current.phase === 'idle' || paused) { if (!inEmergency.current && !card.current) rest(); }
    }, [night, nightHelp, paused, byName, ready, rest]);

    /** Hears his name (or at night a call for help) without a touch. */
    const listening = able && byName && ready && problem === null;
    /** Takes the answer to a card by voice, once the question has been read out. */
    const expect = useCallback((spoken: Promise<void>, take: (text: string) => boolean) => {
        if (!ears.current || !latest.current.byName) return;
        const mine = round.current;
        void spoken.then(() => {
            if (mine !== round.current || inEmergency.current || now.current.phase !== 'idle' || latest.current.paused) return;
            card.current = take;
            listen(ANSWER_MS);
        });
    }, [listen]);
    const forget = useCallback(() => { if (card.current) { card.current = null; rest(); } }, [rest]);

    return useMemo(() => ({
        state, emergency, problem, listening, talk, close, imOk, expect, forget,
        say: (text: string) => void handle(text, false),
        wake: () => ears.current?.wake(),
    }), [state, emergency, problem, listening, talk, close, imOk, expect, forget, handle]);
}

/** A soft sign that he is listening, for those who are not looking at the screen. */
function beep(): void {
    try {
        const context = new AudioContext();
        const tone = context.createOscillator(), level = context.createGain();
        tone.frequency.value = 660;
        level.gain.setValueAtTime(0.0001, context.currentTime);
        level.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.03);
        level.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.22);
        tone.connect(level).connect(context.destination);
        tone.start();
        tone.stop(context.currentTime + 0.25);
        tone.onended = () => { void context.close(); };
    } catch { /* the card on the screen says it too */ }
}
