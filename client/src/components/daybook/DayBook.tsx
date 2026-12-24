import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Check, Hand, Heart, Image as ImageIcon, ThumbsUp, MessageSquare, Mic, NotebookText, Phone, Radio, Sun, Users, Volume2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { getQueueSize, subscribe } from '../../lib/offlineQueue';
import { useFreshPage } from '../../hooks/useFreshPage';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';
import { formatClock } from '../../i18n/format';
import { formatAmount } from '../../lib/medications';
import { doseAnswer } from '../../lib/doseAnswer';
import { hush, speak } from '../../lib/speech';
import type { UnitSystem } from '../../lib/units';
import {
    buildMyDay, clothing, hasPending, isQuiet, NO_PENDING, nextThing, partOfDay, readTitle, withPending, yesOrNo,
    type BookEvent, type BookIntake, type BookPerson, type BookShoppingItem, type DayBookData, type DayItem, type PendingTicks,
} from '../../lib/dayBook';
import { HelpPanel, RexPanel } from './RexPanel';
import type { QuestionState } from './useQuestion';
import { useRex } from './useRex';
import { firstName, itemName, medicineName, u, weatherKey, type BookWeather, type PageProps } from './shared';
import { MessagePhoto, PhotoFrame } from './family';
import { ComingUpPage } from './MorePages';
import TodayPage from './TodayPage';
import { HealthPage, NightPage, NotesPage, PeoplePage, RadioPage } from './OtherPages';
import './daybook.css';

/**
 * The Day Book tablet style: five tabs, no scrolling, one question at a time, and
 * a help button that never leaves the screen. It draws what OpenCare already
 * knows (pages/Kiosk.tsx loads it); its own data comes from /api/kiosk/day-book.
 */

export interface DayBookSettings {
    /** Whose colours the layout wears: OpenCare's own, or the cream paper of the first design. */
    look: 'opencare' | 'paper';
    theme: 'light' | 'dark'; quietStart: string; quietEnd: string; canCall: boolean;
    /** Family photos when the tablet has not been touched for a while. */
    photoFrame: boolean;
    /** Rex listens for his name (lib/ears), and at night for a call for help. */
    listen: boolean; nightHelp: boolean;
    voiceSpeed: 'slow' | 'normal';
}

interface DayBookProps {
    now: Date;
    recipientName: string;
    intakes: BookIntake[];
    events: BookEvent[];
    weather: BookWeather | null;
    units: UnitSystem;
    settings: DayBookSettings;
    /** Sent with a confirmed dose: which kind of screen it came from. */
    source: 'kiosk' | 'phone';
    /** The server's own reminder arrived: ask now, even if "not yet" was said before. */
    reminder: boolean;
    onReminderShown: () => void;
    helpBusy: boolean;
    onOk: () => void;
    onTalk: () => void;
    /** Another window is open over this one. */
    covered: boolean;
    onVisitor: () => void;
    onEmergency: () => void;
    onFamily: () => void;
    reload: () => Promise<void>;
}

type Tab = 'today' | 'people' | 'health' | 'notes' | 'radio';
const TABS: { id: Tab; icon: typeof Sun }[] = [
    { id: 'today', icon: Sun }, { id: 'people', icon: Users }, { id: 'health', icon: Heart }, { id: 'notes', icon: NotebookText }, { id: 'radio', icon: Radio },
];
type Card = { kind: 'dose' | 'undo' | 'early' | 'missed'; key: string } | { kind: 'call'; person: BookPerson };

const HERO = { '--hero': `url("${import.meta.env.BASE_URL}kiosk/hero.jpg")` } as React.CSSProperties;
const BACK_TO_TODAY_MS = 2 * 60_000;
/** An information list is read slowly. */
const BACK_FROM_LIST_MS = 5 * 60_000;
const ASK_AGAIN_MS = 15 * 60_000;
const ASK_TIMES = 2;
const FAMILY_TAPS = 5;
const FAMILY_TAPS_MS = 3_000;
const ACK_KEY = 'opencare.dayBookAcknowledged';
const FRAME_AFTER_MS = 5 * 60_000;
const PENDING_KEY = 'opencare.dayBookPending';
const FRESH_AFTER_MS = 5 * 60_000;
const FRESH_AFTER_CARD_MS = 30 * 60_000;
const ALIVE_EVERY_MS = 30 * 60_000;
const EMPTY: DayBookData = { checkin: null, visit: null, messages: [], photos: [], routine: [], upcoming: [], allergies: [], medicines: [], vitals: [], notes: [], shopping: [], people: [], me: { name: '', address: null, phone: null }, lists: [], emergency: null };

const loadAcknowledged = (): string[] => {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(ACK_KEY) ?? '[]');
        return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
};

const loadPending = (): PendingTicks => {
    try {
        const value = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as Partial<PendingTicks> | null;
        return getQueueSize() > 0 && value?.intakes && value.routine ? { intakes: value.intakes, routine: value.routine } : NO_PENDING;
    } catch {
        return NO_PENDING;
    }
};
/** Local wall-clock time, as the server writes it. */
const localNow = (): string => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
};

const DayBook: React.FC<DayBookProps> = (props) => {
    const { now, settings, intakes, events, reload, reminder, onReminderShown } = props;
    const { t, i18n } = useTranslation(['daybook', 'medications']);
    const [data, setData] = useState<DayBookData | null>(null);
    const [tab, setTab] = useState<Tab>('today');
    const [shopping, setShopping] = useState(false);
    const [coming, setComing] = useState(false);
    const [info, setInfo] = useState<string | null>(null);
    /** Opens a page from its beginning. */
    const open = useCallback((next: Tab) => { setTab(next); setShopping(false); setComing(false); setInfo(null); setSaid(null); }, []);
    const [card, setCard] = useState<Card | null>(null);
    const [said, setSaid] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [offlineSince, setOfflineSince] = useState<Date | null>(() => (navigator.onLine ? null : new Date()));
    const [acknowledged, setAcknowledged] = useState<string[]>(loadAcknowledged);
    // When each dose was last asked about, and how often: once, then one repeat.
    const asked = useRef(new Map<string, { at: number; times: number }>());
    const taps = useRef<number[]>([]);

    const say = useCallback((text: string) => { setSaid(text); void speak(text); }, []);

    const load = useCallback(async () => {
        try {
            const res = await api.get<{ success: boolean; data?: Partial<DayBookData> }>('/api/kiosk/day-book');
            if (res.success) setData({ ...EMPTY, ...res.data });
        } catch {
            setOfflineSince((since) => since ?? new Date());
        }
    }, []);
    // The parent reloads its part every five minutes and on every change: follow it.
    useEffect(() => { void load(); }, [load, intakes, events]);
    useWebSocketUpdates('tasks', () => void load());
    useWebSocketUpdates('shopping', () => void load());
    useWebSocketUpdates('notes', () => void load());
    useWebSocketUpdates('vitals', () => void load());
    useWebSocketUpdates('contacts', () => void load());
    useWebSocketUpdates('info_lists', () => void load());
    useWebSocketUpdates('tablet_messages', () => void load());
    useWebSocketUpdates('presence', () => void load());
    useWebSocketUpdates('medications', () => void load());
    useEffect(() => {
        const online = () => { setOfflineSince(null); void reload(); };
        const offline = () => setOfflineSince(new Date());
        window.addEventListener('online', online);
        window.addEventListener('offline', offline);
        return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
    }, [reload]);

    const book = data ?? EMPTY;
    const [pending, setPending] = useState<PendingTicks>(loadPending);
    useEffect(() => {
        try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch { /* kept until the page reloads */ }
    }, [pending]);
    // Sent: from here on the server's own answer counts again.
    useEffect(() => subscribe((size) => {
        if (size > 0) return;
        setSaid(null);
        void Promise.all([reload(), load()]).then(() => setPending((p) => (hasPending(p) ? NO_PENDING : p)));
    }), [reload, load]);
    const items = useMemo(() => {
        const day = withPending(intakes, book.routine, pending);
        return buildMyDay(day.intakes, day.routine, now);
    }, [intakes, book.routine, pending, now]);
    const quiet = isQuiet(now, settings.quietStart, settings.quietEnd);
    const waiting = items.find((i) => i.kind === 'pills' && (i.state === 'due' || i.state === 'late'));
    // Bedtime pills are often due in quiet hours: they come before the sleeping page.
    const sleeping = quiet && tab === 'today' && !waiting;

    const english = (i18n.resolvedLanguage ?? '').startsWith('en');
    const rex = useRex({
        able: english, byName: settings.listen,
        night: sleeping, nightHelp: settings.nightHelp, slow: settings.voiceSpeed === 'slow', paused: props.covered,
        emergencyWords: t(book.emergency ? 'daybook:rex.emergency' : 'daybook:rex.emergencyNoNumber', { number: book.emergency }),
        emergencyNumber: book.emergency ?? t('daybook:rex.theNumber'),
        answerHere: (text) => {
            const { weather } = props;
            if (!weather || !/\b(coat|jacket|umbrella|sweater|weather|temperature|cold|hot|warm|rain|raining|snow|snowing|slippery)\b/i.test(text) || !/\b(do i|should i|what|what's|how|is it|will it)\b/i.test(text)) return null;
            const { wear, also } = clothing(weather.feelsLikeC, weather.dayCode);
            return [t('daybook:rex.weather', { sky: t(`daybook:weather.${weatherKey(weather.code)}`), temp: Math.round(weather.temp) }), t(`daybook:wear.${wear}`), also && t(`daybook:wear.${also}`)].filter(Boolean).join(' ');
        },
        onDone: () => { void reload(); void load(); },
    });
    /** Nothing comes up by itself in the middle of a conversation. */
    const talking = rex.state.phase !== 'idle' || rex.emergency !== null;
    // What a spoken answer does to the card that is open. Set below, on every render.
    const take = useRef<(key: string, text: string) => boolean>(() => false);
    const { ask, forget } = rex;
    /** `unclear`: what to say when the answer was not understood; without it he is only telling something. */
    const askAloud = useCallback((key: string, text: string, unclear?: string) => ask({ key, text, unclear, take: (heard) => take.current(key, heard) }), [ask]);

    const message = quiet ? undefined : events.find((e) =>
        readTitle(e.title).kind === 'message' && new Date(e.start_time) <= now && !acknowledged.includes(`${e.id}|${e.start_time}`));
    const messageKey = message ? `message ${message.id}` : null;
    const messageText = message ? readTitle(message.title).text : null;
    useEffect(() => { if (messageKey && messageText) askAloud(messageKey, `${t('daybook:message.title')}. ${messageText}`); }, [messageKey, messageText, t, askAloud]);
    const acknowledge = () => {
        if (!message) return;
        const next = [...acknowledged, `${message.id}|${message.start_time}`].slice(-50);
        setAcknowledged(next);
        try { localStorage.setItem(ACK_KEY, JSON.stringify(next)); } catch { /* it stays quiet until the page reloads */ }
    };

    // A quiet morning: the server asks, and tells the family if nobody answers.
    const checkin = !message && !talking && book.checkin !== null;
    useEffect(() => { if (checkin) askAloud('checkin', t('daybook:checkin.ask'), t('daybook:checkin.unclear')); }, [checkin, t, askAloud]);
    const answerCheckin = (answer: 'fine' | 'not_good') => {
        void save(() => api.post('/api/kiosk/day-book/checkin', { answer }));
        say(t(`daybook:checkin.${answer}_reply`));
    };
    // Any touch is a sign of life. Said rarely, except while a question is open.
    const lastAlive = useRef(0);
    const alive = () => {
        const at = Date.now();
        if (at - lastAlive.current < ALIVE_EVERY_MS && !checkin) return;
        lastAlive.current = at;
        api.post('/api/kiosk/day-book/alive', {}).catch(() => { lastAlive.current = 0; });
    };

    // Family words and photos wait for the day, and for pills to be answered first.
    const letter = !quiet && !message && !card && !checkin && !talking ? book.messages[0] ?? null : null;
    const letterId = letter?.id ?? null;
    const letterText = letter ? `${t(letter.has_photo ? 'daybook:letter.photo' : 'daybook:letter.title', { name: firstName(letter.author_name) })}. ${letter.content}` : '';
    useEffect(() => { if (letterId) askAloud(`letter ${letterId}`, letterText); }, [letterId, letterText, askAloud]);
    const answerLetter = (reply: 'thanks' | 'love' | 'call' | null) => {
        if (!letter) return;
        void save(() => api.post(`/api/kiosk/day-book/messages/${letter.id}/seen`, { reply }));
        if (reply) setSaid(t('daybook:letter.sent', { name: firstName(letter.author_name) }));
    };

    // The dose question comes by itself at its time, never in quiet hours.
    useEffect(() => {
        if (!waiting || !waiting.due || card || message || letter || checkin || talking) return;
        const before = asked.current.get(waiting.key);
        const timeToAsk = now >= waiting.due && !quiet && (!before || (before.times < ASK_TIMES && now.getTime() - before.at >= ASK_AGAIN_MS));
        if (!reminder && !timeToAsk) return;
        asked.current.set(waiting.key, { at: now.getTime(), times: (before?.times ?? 0) + 1 });
        setCard({ kind: 'dose', key: waiting.key });
        if (reminder) onReminderShown();
        askAloud(`dose ${waiting.key}`, t(`daybook:dose.ask.${waiting.period}`), t('daybook:dose.unclear'));
    }, [waiting, card, message, letter, checkin, talking, askAloud, now, quiet, reminder, onReminderShown, t]);

    // Every page finds its own way back to Today.
    const [touched, setTouched] = useState(0);
    useEffect(() => {
        if ((tab === 'today' && !coming) || card || message) return;
        const id = setTimeout(() => open('today'), info && info !== 'menu' ? BACK_FROM_LIST_MS : BACK_TO_TODAY_MS);
        return () => clearTimeout(id);
    }, [tab, coming, info, touched, card, message, open]);

    // Photos when nothing needs the resident. A touch, or anything due, ends them.
    const [framed, setFramed] = useState(false);
    const calm = settings.photoFrame && tab === 'today' && !coming && !quiet && !waiting && !card && !message && !letter && !checkin && !talking && book.photos.length > 0;
    useEffect(() => {
        setFramed(false);
        if (!calm) return;
        const id = setTimeout(() => setFramed(true), FRAME_AFTER_MS);
        return () => clearTimeout(id);
    }, [calm, touched]);

    /** Saves, then reads the day again. Without internet a tick is kept here and sent later. */
    const save = async <T,>(action: () => Promise<T>, offline?: (p: PendingTicks) => PendingTicks): Promise<T | null> => {
        if (busy) return null;
        setBusy(true);
        try {
            const result = await action();
            if ((result as { queued?: boolean } | null)?.queued) {
                if (offline) setPending(offline);
                say(t('daybook:savedOffline'));
                return null;
            }
            await Promise.all([reload(), load()]);
            return result;
        } catch {
            say(t('daybook:saveError'));
            return null;
        } finally {
            setBusy(false);
        }
    };

    const onItem = (item: DayItem) => {
        if (item.kind === 'routine') {
            const done = item.state !== 'done';
            void save(() => api.put(`/api/kiosk/day-book/routine/${item.routineId}`, { done, ticked_at: Date.now() }),
                (p) => ({ ...p, routine: { ...p.routine, [item.routineId ?? '']: done ? localNow() : null } }));
            return;
        }
        const kind = item.state === 'done' ? 'undo' : item.state === 'todo' ? 'early' : item.state === 'missed' ? 'missed' : 'dose';
        setCard({ kind, key: item.key });
    };
    const cardItem = card && card.kind !== 'call' ? items.find((i) => i.key === card.key) ?? null : null;
    /** True when it is saved on the server. */
    const confirmDose = async (): Promise<boolean> => {
        if (!cardItem) return false;
        const path = card?.kind === 'undo' ? '/api/kiosk/day-book/intakes/undo' : '/api/kiosk/intakes/confirm';
        const ids = cardItem.intakes.filter((i) => (card?.kind === 'undo' ? i.status === 'taken' : i.status === 'pending')).map((i) => i.id);
        const taken = card?.kind !== 'undo';
        const saved = await save(() => api.post(path, { intake_ids: ids, source: props.source, ticked_at: Date.now() }),
            (p) => ({ ...p, intakes: { ...p.intakes, ...Object.fromEntries(ids.map((id) => [id, taken ? localNow() : null])) } }));
        setCard(null);
        return saved !== null;
    };

    /** The card on top, which is the only one a spoken answer may reach. */
    const topCard = messageKey ?? (checkin ? 'checkin' : letter ? `letter ${letter.id}` : card?.kind === 'dose' && cardItem ? `dose ${card.key}` : null);
    take.current = (key, text) => {
        if (key !== topCard || busy) return false;
        const answer = yesOrNo(text);
        if (message) {
            if (answer !== 'yes' && !/\b(ok|okay|got it|thank|thanks|all right|alright)\b/i.test(text)) return false;
            acknowledge();
            say(t('daybook:message.noted'));
            return true;
        }
        if (checkin) {
            const bad = /\b(no|not|bad|ill|sick|unwell|terrible|awful|poorly)\b/i.test(text);
            if (!bad && answer !== 'yes' && !/\b(fine|good|ok|okay|all right|alright|well)\b/i.test(text)) return false;
            answerCheckin(bad ? 'not_good' : 'fine');
            return true;
        }
        if (letter) {
            const reply = /\bcall\b|\bphone\b/i.test(text) ? 'call' : /\bthank/i.test(text) ? 'thanks' : null;
            if (!reply && !/\b(ok|okay|lovely|nice)\b/i.test(text)) return false;
            answerLetter(reply);
            say(reply ? t('daybook:letter.sent', { name: firstName(letter.author_name) }) : t('daybook:message.noted'));
            return true;
        }
        if (card?.kind !== 'dose' || !cardItem) return false;
        const dose = doseAnswer(text);
        if (!dose) return false;
        const name = itemName(t, cardItem);
        // Said back, so that a misheard yes does not go unnoticed. save() speaks when it could not be saved.
        if (dose === 'yes') { void confirmDose().then((saved) => { if (saved) say(t('daybook:dose.ticked', { name })); }); return true; }
        const again = (asked.current.get(cardItem.key)?.times ?? 0) < ASK_TIMES;
        setCard(null);
        say(t(dose === 'unsure' ? 'daybook:dose.unsure' : again ? 'daybook:dose.askLater' : 'daybook:dose.notTicked'));
        return true;
    };
    useEffect(() => { forget(topCard); }, [topCard, forget]);
    const asking = Boolean(message || checkin || letter || card);
    // A new version waits for a quiet moment by day: never in a conversation, and never at
    // night, when somebody may be counting on "Rex, help". An unanswered card comes back by itself.
    useFreshPage(quiet || talking || props.covered || busy ? null : asking ? FRESH_AFTER_CARD_MS : FRESH_AFTER_MS);

    // The tablet stays awake: a sleeping screen neither shows the day nor hears a call for help.
    useEffect(() => {
        if (!('wakeLock' in navigator)) return;
        let lock: WakeLockSentinel | null = null;
        const keep = () => { if (document.visibilityState === 'visible') navigator.wakeLock.request('screen').then((l) => { lock = l; }).catch(() => undefined); };
        keep();
        document.addEventListener('visibilitychange', keep);
        return () => { document.removeEventListener('visibilitychange', keep); void lock?.release().catch(() => undefined); };
    }, []);

    const talk = () => { if (english) rex.talk(sleeping); else { hush(); props.onTalk(); } };

    const cornerTap = () => {
        const at = Date.now();
        taps.current = [...taps.current.filter((x) => at - x < FAMILY_TAPS_MS), at];
        if (taps.current.length >= FAMILY_TAPS) { taps.current = []; props.onFamily(); }
    };

    const name = props.recipientName;
    const strip = ((): string => {
        if (said) return said;
        if (sleeping) return t('daybook:say.sleep', { time: formatClock(new Date(`2000-01-01T${settings.quietEnd}:00`)), name });
        if (tab === 'today' && coming) return t('daybook:say.coming');
        if (tab === 'notes' && info) return t(info === 'menu' ? 'daybook:say.info' : 'daybook:say.list');
        if (tab === 'notes') return t(shopping || book.notes.length === 0 ? 'daybook:say.shopping' : 'daybook:say.notes');
        if (tab !== 'today') return t(`daybook:say.${tab}`);
        const next = nextThing(items, events, now);
        const greeting = t(`daybook:say.${partOfDay(now.getHours())}`, { name });
        if (!next) return `${greeting} ${t('daybook:say.clear')}`;
        const what = next.item ? itemName(t, next.item) : next.event?.title ?? '';
        return `${greeting} ${t(next.word === 'late' ? 'daybook:say.late' : 'daybook:say.next', { what, time: formatClock(next.at) })}`;
    })();

    const page: PageProps = { data: book, now, weather: props.weather, offlineSince, say };
    const theme = (sleeping || (quiet && tab === 'today')) && !rex.emergency ? 'night' : settings.theme;

    return (
        <div className="daybook" data-theme={theme} data-look={settings.look} style={HERO} onPointerDown={() => { setTouched((n) => n + 1); alive(); rex.wake(); }}>
            <main className="db-page">
                {data === null && offlineSince === null ? <p className="db-empty">{t('daybook:loading')}</p>
                    : sleeping ? <NightPage {...page} ears={!settings.listen || !settings.nightHelp ? 'off' : rex.listening ? 'on' : rex.problem ? 'failed' : 'off'} />
                        : tab === 'today' && coming ? <ComingUpPage {...page} events={events} onBack={() => open('today')} />
                        : tab === 'today' ? <TodayPage {...page} items={items} events={events} units={props.units} onItem={onItem} onComing={() => { setComing(true); setSaid(null); }} />
                            : tab === 'people' ? <PeoplePage {...page} canCall={settings.canCall} onCall={(person) => setCard({ kind: 'call', person })} onVisitor={props.onVisitor} />
                                : tab === 'health' ? <HealthPage {...page} name={name} units={props.units} onEmergency={props.onEmergency} />
                                    : tab === 'notes' ? (
                                        <NotesPage
                                            {...page}
                                            shopping={shopping}
                                            onShopping={(next) => { setShopping(next); setSaid(null); }}
                                            info={info}
                                            onInfo={(next) => { setInfo(next); setSaid(null); }}
                                            onTick={(item: BookShoppingItem) => void save(() => api.put(`/api/kiosk/day-book/shopping/${item.id}`, { checked: !item.is_checked }))}
                                            onAdd={async (item) => (await save(() => api.post<{ data: { id: string; already: boolean } }>('/api/kiosk/day-book/shopping', { name: item })))?.data ?? null}
                                            onShare={(id, section, hidden) => void save(() => api.put(`/api/kiosk/day-book/visit/${id}`, { section, hidden }))}
                                            onUndoAdd={async (id) => { await save(() => api.post(`/api/kiosk/day-book/shopping/${id}/undo`, {})); setSaid(null); }}
                                        />
                                    ) : <RadioPage {...page} />}
            </main>

            <nav className="db-rail" aria-label={t('daybook:tabs.label')}>
                {TABS.map(({ id, icon: Icon }) => (
                    <button key={id} type="button" className="db-tab" aria-current={tab === id ? 'page' : undefined} onClick={() => open(id)}>
                        <Icon style={u(46)} aria-hidden="true" />
                        {t(`daybook:tabs.${id}`)}
                    </button>
                ))}
            </nav>
            <div className="db-corner" onPointerDown={cornerTap} onClick={() => open('today')} aria-hidden="true" />

            <footer className="db-strip">
                <button type="button" className="db-mic" onClick={talk}>
                    <Mic style={u(40)} aria-hidden="true" />
                    <span>{sleeping ? t('daybook:whisper') : t('daybook:talk', { name: t('daybook:assistant') })}
                        {rex.listening && !sleeping && <small>{t('daybook:rex.orSay')}</small>}</span>
                </button>
                <p className="db-say" aria-live="polite"><b>{t('daybook:assistant')}:</b> {strip}</p>
                {!sleeping && (
                    <button type="button" className="db-help ok" onClick={props.onOk} disabled={props.helpBusy}>
                        <ThumbsUp style={u(40)} aria-hidden="true" />{t('daybook:ok')}
                    </button>
                )}
                <button type="button" className="db-help" onClick={() => rex.raise('button')}>
                    <Hand style={u(40)} aria-hidden="true" />{t('daybook:help')}
                </button>
            </footer>

            {message && messageText && (
                <Moment ears={rex.question} urgent icon={MessageSquare} title={t('daybook:message.title')} heading={messageText}>
                    <button type="button" className="db-btn big yes" onClick={acknowledge}><Check style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:message.ok')}</button>
                    <button type="button" className="db-btn big" onClick={() => void speak(messageText)}><Volume2 style={u(44)} aria-hidden="true" />{t('daybook:message.again')}</button>
                </Moment>
            )}

            {checkin && (
                <Moment ears={rex.question} calm icon={Hand} title={t('daybook:checkin.title', { name })} heading={t('daybook:checkin.ask')}>
                    <button type="button" className="db-btn big yes" disabled={busy} onClick={() => answerCheckin('fine')}><Check style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:checkin.fine')}</button>
                    <button type="button" className="db-btn big" disabled={busy} onClick={() => answerCheckin('not_good')}>{t('daybook:checkin.not_good')}</button>
                </Moment>
            )}

            {letter && (
                <Moment ears={rex.question} calm icon={letter.has_photo ? ImageIcon : MessageSquare} title={t(letter.has_photo ? 'daybook:letter.photo' : 'daybook:letter.title', { name: firstName(letter.author_name) })}
                    heading={letter.content} before={letter.has_photo ? <MessagePhoto id={letter.id} /> : undefined} three>
                    <button type="button" className="db-btn big yes" disabled={busy} onClick={() => answerLetter('thanks')}>{t('daybook:letter.thanks')}</button>
                    <button type="button" className="db-btn big blue" disabled={busy} onClick={() => answerLetter('call')}>{t('daybook:letter.call')}</button>
                    <button type="button" className="db-btn big" disabled={busy} onClick={() => answerLetter(null)}>{t('daybook:dose.ok')}</button>
                </Moment>
            )}

            {framed && calm && (
                <PhotoFrame photos={book.photos} now={now} onClose={() => setFramed(false)} next={((): string => {
                    const next = nextThing(items, events, now);
                    return next ? t('daybook:say.next', { what: next.item ? itemName(t, next.item) : next.event?.title ?? '', time: formatClock(next.at) }) : '';
                })()} />
            )}

            {!message && !checkin && card?.kind === 'call' && (
                <Moment icon={Phone} title={card.person.name} heading={t('daybook:people.ask', { name: firstName(card.person.name) })}
                    before={card.person.avatar_url ? <img className="db-photo db-caller" src={card.person.avatar_url} alt="" /> : undefined}>
                    <a className="db-btn big yes" href={`tel:${(card.person.phone ?? '').replace(/[^\d+*#]/g, '')}`} onClick={() => setCard(null)}>
                        <Phone style={u(44)} aria-hidden="true" />{t('daybook:people.yes', { name: firstName(card.person.name) })}
                    </a>
                    <button type="button" className="db-btn big" onClick={() => setCard(null)}><X style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:people.no')}</button>
                </Moment>
            )}

            {!message && !checkin && cardItem && card && card.kind !== 'call' && (
                <Moment
                    ears={card.kind === 'dose' ? rex.question : null}
                    icon={Bell}
                    title={`${formatClock(cardItem.due)}  ${itemName(t, cardItem)}`}
                    before={(
                        <div className="db-dose">
                            {cardItem.intakes.slice(0, 4).map((i) => (
                                <div key={i.id} className="db-card">
                                    <b>{medicineName(i.medication_name, i.dosage)}</b>
                                    {[formatAmount(t, i.quantity, i.unit, i.form), i.with_food === 'with' || i.with_food === 'without' ? t(`daybook:with.${i.with_food}`) : null, i.instructions].filter(Boolean).join(', ')}
                                </div>
                            ))}
                            {cardItem.intakes.length > 4 && <b>+ {cardItem.intakes.length - 4}</b>}
                        </div>
                    )}
                    heading={card.kind === 'dose' ? t(`daybook:dose.ask.${cardItem.period}`)
                        : card.kind === 'undo' ? t('daybook:dose.undoAsk', { name: itemName(t, cardItem) })
                            : t(`daybook:dose.${card.kind}Title`, { time: formatClock(cardItem.due) })}
                    hint={card.kind === 'dose' ? t('daybook:dose.hint') : undefined}
                    text={card.kind === 'early' || card.kind === 'missed' ? t(`daybook:dose.${card.kind}`, { time: formatClock(cardItem.due) }) : undefined}
                >
                    {card.kind === 'dose' || card.kind === 'undo' ? (
                        <>
                            <button type="button" className="db-btn big yes" disabled={busy} onClick={() => void confirmDose()}>
                                <Check style={u(44)} strokeWidth={3} aria-hidden="true" />{t(card.kind === 'dose' ? 'daybook:dose.yes' : 'daybook:dose.undoYes')}
                            </button>
                            <button type="button" className="db-btn big" onClick={() => setCard(null)}>
                                <X style={u(44)} strokeWidth={3} aria-hidden="true" />{t(card.kind === 'dose' ? 'daybook:dose.no' : 'daybook:dose.undoNo')}
                            </button>
                        </>
                    ) : <button type="button" className="db-btn big" onClick={() => setCard(null)}>{t('daybook:dose.ok')}</button>}
                </Moment>
            )}

            {rex.state.phase !== 'idle' && !rex.emergency && (
                <RexPanel state={rex.state} canCall={settings.canCall} onSay={rex.say} onTalk={() => rex.talk(sleeping)} onType={() => { rex.close(); props.onTalk(); }} onClose={rex.close} />
            )}
            {rex.emergency && (
                <HelpPanel words={t(book.emergency ? 'daybook:rex.emergency' : 'daybook:rex.emergencyNoNumber', { number: book.emergency })} help={rex.emergency} listNames={rex.listNames} onReason={rex.because}
                    canCall={settings.canCall} person={book.people.find((p) => p.phone) ?? null} onOk={rex.imOk} />
            )}
        </div>
    );
};

const Moment: React.FC<{
    /** He listens for the answer to this card. */
    ears?: QuestionState | null;
    icon: typeof Bell; title: string; heading: string; urgent?: boolean; calm?: boolean; three?: boolean; before?: React.ReactNode; text?: string; hint?: string; children: React.ReactNode;
}> = ({ ears, icon: Icon, title, heading, urgent, calm, three, before, text, hint, children }) => {
    const { t } = useTranslation('daybook');
    const listening = ears?.listening === true;
    return (
    <div className="db-veil" role="alertdialog" aria-modal="true" aria-label={heading}>
        <div className="db-moment" data-tone={urgent ? 'urgent' : calm ? 'calm' : 'now'} data-ears={listening ? 'open' : undefined}>
            <header>
                {listening ? <Mic style={u(46)} aria-hidden="true" /> : <Icon style={u(46)} aria-hidden="true" />}
                <span className="db-ellipsis">{title}</span>
                {listening && <span className="db-ears" role="status">{t('daybook:rex.listening')}</span>}
            </header>
            <div className="body">
                {before}
                {heading && <h2>{heading}</h2>}
                {ears?.heard && <p className="db-heard"><b>{t('daybook:rex.heard')}</b> {ears.heard}</p>}
                {text && <p style={{ fontSize: 'calc(32 * var(--u))', marginBottom: 'calc(20 * var(--u))' }}>{text}</p>}
                <div className={three ? 'answers three' : React.Children.count(React.isValidElement<{ children?: React.ReactNode }>(children) && children.type === React.Fragment ? children.props.children : children) > 1 ? 'answers' : 'answers one'}>{children}</div>
                {hint && <p className="hint">{hint}</p>}
            </div>
        </div>
    </div>
    );
};

export default DayBook;
