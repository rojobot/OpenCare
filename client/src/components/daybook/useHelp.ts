import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import type { Ears } from '../../lib/ears';
import { saysNothing, saysOk } from '../../lib/helpWords';
import { setManner, speak } from '../../lib/speech';
import type { Owner } from '../../lib/dayBook';
import { namedIn, whoSaid, withoutName } from '../../lib/household';
import { firstName } from './shared';

/**
 * A call for help, by the red button or by voice. The family is told first. Then Rex
 * says out loud what he has done, asks what is wrong and passes it on, and says so when
 * somebody answers. Nothing here ever says that help is coming.
 */
export interface HelpState {
    /** The message to the family really went out. */
    told: boolean;
    names: string[];
    /** What is wrong, and whether the family has it. */
    reason: string | null;
    reasonTold: boolean;
    /** On a shared tablet: who needs help. null until somebody says so. */
    who: string | null;
    /** Who said they are on it. */
    seenBy: string | null;
    listening: boolean;
}
interface Status { told: string[]; reason: string | null; seen_by: string | null; who?: string | null }
export type HelpHow = 'button' | 'voice' | 'night';

const RETRY_MS = 10_000;
const POLL_MS = 5_000;
/** Without an answer from the family he says so, and says the number again. */
const REMIND_MS = 2 * 60_000;
const REMINDERS = 3;
const WHY_MS = 15_000;
const OK_MS = 60_000;

interface Options {
    ears: MutableRefObject<Ears | null>;
    hears: MutableRefObject<boolean>;
    emergencyWords: string;
    /** The number to call, or the words for it. */
    number: string;
    /** Everybody who uses this tablet, when that is more than one. */
    people: Owner[];
    /** Opens the microphone for this call, if it was closed. */
    openEars: () => void;
    /** Back to how it was before the call. */
    release: () => void;
}

export function useHelp({ ears, hears, emergencyWords, number, people, openEars, release }: Options) {
    const { t } = useTranslation('daybook');
    const [state, setState] = useState<HelpState | null>(null);
    const now = useRef(state);
    const active = useRef(false);
    /** Raised when a call starts or ends: whatever belongs to an older one is dropped. */
    const round = useRef(0);
    /** One sentence after the other: a second one would cut the first short. */
    const line = useRef<Promise<void>>(Promise.resolve());
    const queued = useRef(0);
    const asking = useRef(false);
    /** Two people use this tablet, and nobody has said which of them needs help. The alert has gone out for both. */
    const whoOpen = useRef(false);
    const missed = useRef(0);
    const saidTold = useRef(false);
    const latest = useRef({ emergencyWords, number, people, openEars, release, t });
    latest.current = { emergencyWords, number, people, openEars, release, t };

    const change = useCallback((patch: Partial<HelpState>) => {
        if (!now.current) return;
        now.current = { ...now.current, ...patch };
        setState(now.current);
    }, []);
    const listNames = useCallback((names: string[]): string => {
        const first = names.map(firstName);
        if (first.length === 0 || first.length > 3) return latest.current.t('daybook:rex.yourFamily');
        const last = first[first.length - 1];
        return first.length === 1 ? last : `${first.slice(0, -1).join(', ')} ${latest.current.t('daybook:rex.and')} ${last}`;
    }, []);

    const listen = useCallback(() => {
        if (!active.current || queued.current > 0 || !hears.current) return;
        change({ listening: true });
        ears.current?.setMode('ask', asking.current || whoOpen.current ? WHY_MS : OK_MS);
    }, [change, ears, hears]);

    /** Says it when its turn comes, in the words that are true by then. */
    const tell = useCallback((words: () => string | null) => {
        const mine = round.current;
        queued.current += 1;
        line.current = line.current.then(async () => {
            const text = mine === round.current ? words() : null;
            if (text) {
                change({ listening: false });
                ears.current?.setMode('off');
                await speak(text, true);
            }
            queued.current -= 1;
            if (mine === round.current) listen();
        });
    }, [change, ears, listen]);

    const toldWords = useCallback((): string | null => {
        if (saidTold.current) return null;
        saidTold.current = true;
        return latest.current.t('daybook:rex.toldNames', { names: listNames(now.current?.names ?? []) });
    }, [listNames]);
    const either = useCallback((): string => latest.current.people.map((p) => p.name).join(` ${latest.current.t('daybook:rex.or')} `), []);
    const ask = useCallback(() => tell(() => {
        const say = latest.current.t;
        if (asking.current && whoOpen.current) return say(hears.current ? 'daybook:rex.whoWhy' : 'daybook:rex.whoWhyTouch', { names: either() });
        if (whoOpen.current) return say('daybook:rex.whoOnly', { names: either() });
        return asking.current ? say(hears.current ? 'daybook:rex.why' : 'daybook:rex.whyTouch') : null;
    }), [either, hears, tell]);

    /** Tries until it goes out or the call is over. */
    const send = useCallback(async <T,>(body: object, first?: () => void): Promise<T | null> => {
        const mine = round.current;
        for (let tries = 0; mine === round.current; tries += 1) {
            try { return (await api.post<{ data?: T }>('/api/kiosk/status', body)).data ?? null; } catch { if (tries === 0) first?.(); }
            await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
        return null;
    }, []);

    const sendReason = useCallback(async (reason: string, voice: boolean) => {
        const mine = round.current;
        // A reason needs a call to belong to.
        while (mine === round.current && !now.current?.told) await new Promise((resolve) => setTimeout(resolve, 500));
        if (mine !== round.current) return;
        const kept = await send<{ reason: string }>({ kind: 'help_reason', reason, voice }, () => tell(() => latest.current.t('daybook:rex.telling')));
        if (mine !== round.current) return;
        change({ reasonTold: true, reason: kept?.reason ?? reason });
        tell(() => {
            const seen = now.current?.seenBy;
            return `${latest.current.t('daybook:rex.reasonTold', { names: listNames(now.current?.names ?? []) })} ${seen === null || seen === undefined ? latest.current.t('daybook:rex.nobodyYet', { number: latest.current.number }) : ''}`.trim();
        });
    }, [change, listNames, send, tell]);

    /** Which of the two it is, by touch or by voice. */
    const itIs = useCallback((person: Owner) => {
        if (!active.current || !whoOpen.current) return;
        whoOpen.current = false;
        change({ who: person.name });
        const mine = round.current;
        void (async () => {
            while (mine === round.current && !now.current?.told) await new Promise((resolve) => setTimeout(resolve, 500));
            if (mine !== round.current) return;
            await send({ kind: 'help_who', person: person.id });
            if (mine === round.current) tell(() => latest.current.t('daybook:rex.whoTold', { name: person.name }));
        })();
    }, [change, send, tell]);

    /** What is wrong, by touch or by voice. */
    const because = useCallback((reason: string, voice = false) => {
        if (!active.current || !asking.current) return;
        asking.current = false;
        ears.current?.setMode('off');
        change({ reason, listening: false });
        missed.current = 0;
        void sendReason(reason, voice).then(() => { if (active.current && whoOpen.current) ask(); });
    }, [ask, change, ears, sendReason]);

    const refresh = useCallback(async () => {
        const mine = round.current;
        try {
            const status = (await api.get<{ data?: Status | null }>('/api/kiosk/help')).data;
            if (mine !== round.current || !status || !now.current?.told) return;
            if (status.told.length) change({ names: status.told });
            if (status.who && whoOpen.current) { whoOpen.current = false; change({ who: status.who }); }
            if (status.reason && asking.current) { asking.current = false; change({ reason: status.reason, reasonTold: true }); }
            if (status.seen_by !== null && now.current.seenBy === null) {
                change({ seenBy: status.seen_by });
                tell(() => (status.seen_by ? latest.current.t('daybook:rex.seen', { name: firstName(status.seen_by) }) : latest.current.t('daybook:rex.seenBySomebody')));
            }
        } catch { /* asked again in a moment */ }
    }, [change, tell]);

    /** `how` null: Rex's own server has already told the family. */
    const raise = useCallback((how: HelpHow | null) => {
        round.current += 1;
        const mine = round.current;
        active.current = true;
        asking.current = true;
        whoOpen.current = latest.current.people.length > 1;
        missed.current = 0;
        saidTold.current = false;
        now.current = { told: how === null, names: [], reason: null, reasonTold: false, who: null, seenBy: null, listening: false };
        setState(now.current);
        setManner({ volume: 1 });
        ears.current?.setMode('off');
        if (how) {
            void send<{ told?: string[] }>({ kind: 'help', how }).then((sent) => {
                if (mine !== round.current) return;
                change({ told: true, names: sent?.told ?? [] });
                tell(toldWords);
            });
        } else void refresh();
        tell(() => latest.current.emergencyWords);
        tell(() => (now.current?.told ? toldWords() : latest.current.t('daybook:rex.telling')));
        ask();
        latest.current.openEars();
    }, [ask, change, ears, refresh, send, tell, toldWords]);

    /** Never takes the alert back: the family hear that the resident says they are OK, and still check. */
    const imOk = useCallback(() => {
        const told = now.current?.told ?? false;
        round.current += 1;
        const mine = round.current;
        active.current = false;
        asking.current = false;
        whoOpen.current = false;
        now.current = null;
        setState(null);
        if (told) api.post('/api/kiosk/status', { kind: 'safe' }).catch(() => undefined);
        void speak(latest.current.t(told ? 'daybook:rex.okThen' : 'daybook:rex.okUntold'), true).then(() => { if (mine === round.current) latest.current.release(); });
    }, []);

    const onText = useCallback((text: string) => {
        if (saysOk(text)) { imOk(); return; }
        const person = whoOpen.current ? whoSaid(text, latest.current.people) : null;
        if (person) itIs(person);
        // Heard by its sound alone: then the name was all there was.
        const rest = !person ? text : namedIn(text, [person]) ? withoutName(text, person) : '';
        if (!asking.current) { if (!person) { if (whoOpen.current) onSilence.current(); else listen(); } return; }
        if (!rest || saysNothing(rest)) { if (person) { missed.current = 0; ask(); } else onSilence.current(); return; }
        // The family get the whole sentence: a name in it may matter.
        because(text, true);
    }, [ask, because, imOk, itIs, listen]);

    const onSilence = useRef<() => void>(() => undefined);
    onSilence.current = () => {
        change({ listening: false });
        // Asked twice. After that the choices stay on the screen.
        if ((asking.current || whoOpen.current) && missed.current === 0) { missed.current = 1; ask(); return; }
        latest.current.release();
    };

    const open = state !== null;
    useEffect(() => {
        if (!open) return;
        const poll = setInterval(() => { if (now.current?.told) void refresh(); }, POLL_MS);
        let said = 0;
        const remind = setInterval(() => {
            if (now.current?.seenBy !== null || said >= REMINDERS) return;
            said += 1;
            tell(() => (now.current?.told ? latest.current.t('daybook:rex.nobodyYet', { number: latest.current.number }) : `${latest.current.t('daybook:rex.telling')} ${latest.current.emergencyWords}`));
        }, REMIND_MS);
        return () => { clearInterval(poll); clearInterval(remind); };
    }, [open, refresh, tell]);

    return useMemo(() => ({ state, active, raise, imOk, because, itIs, listen, listNames, onText, onSilence }), [state, raise, imOk, because, itIs, listen, listNames, onText]);
}
