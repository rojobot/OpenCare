import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Check, Hand, Heart, MessageSquare, Mic, NotebookText, Phone, Radio, Sun, Users, Volume2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';
import { formatClock, intlLocale } from '../../i18n/format';
import { formatAmount } from '../../lib/medications';
import type { UnitSystem } from '../../lib/units';
import {
    buildMyDay, isQuiet, nextThing, partOfDay, readTitle,
    type BookEvent, type BookIntake, type BookPerson, type BookShoppingItem, type DayBookData, type DayItem,
} from '../../lib/dayBook';
import { firstName, itemName, medicineName, u, type BookWeather, type PageProps } from './shared';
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
    onHelp: () => void;
    onTalk: () => void;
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
const ASK_AGAIN_MS = 15 * 60_000;
const FAMILY_TAPS = 5;
const FAMILY_TAPS_MS = 3_000;
const ACK_KEY = 'opencare.dayBookAcknowledged';
const EMPTY: DayBookData = { routine: [], upcoming: [], allergies: [], medicines: [], vitals: [], notes: [], shopping: [], people: [] };

const loadAcknowledged = (): string[] => {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(ACK_KEY) ?? '[]');
        return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
};

const speak = (text: string) => {
    try {
        if (!('speechSynthesis' in window)) return;
        window.speechSynthesis.cancel();
        const words = new SpeechSynthesisUtterance(text);
        words.lang = intlLocale();
        words.rate = 0.9;
        window.speechSynthesis.speak(words);
    } catch { /* no voice on this device: the words stay on the screen */ }
};

const DayBook: React.FC<DayBookProps> = (props) => {
    const { now, settings, intakes, events, reload, reminder, onReminderShown } = props;
    const { t } = useTranslation(['daybook', 'medications']);
    const [data, setData] = useState<DayBookData | null>(null);
    const [tab, setTab] = useState<Tab>('today');
    const [shopping, setShopping] = useState(false);
    /** Opens a page from its beginning. */
    const open = (next: Tab) => { setTab(next); setShopping(false); setSaid(null); };
    const [card, setCard] = useState<Card | null>(null);
    const [said, setSaid] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [offlineSince, setOfflineSince] = useState<Date | null>(() => (navigator.onLine ? null : new Date()));
    const [acknowledged, setAcknowledged] = useState<string[]>(loadAcknowledged);
    // When each dose was last asked about, and how often: once, then one repeat.
    const asked = useRef(new Map<string, { at: number; times: number }>());
    const taps = useRef<number[]>([]);

    const say = useCallback((text: string) => { setSaid(text); speak(text); }, []);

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
    useWebSocketUpdates('medications', () => void load());
    useEffect(() => {
        const online = () => { setOfflineSince(null); void reload(); };
        const offline = () => setOfflineSince(new Date());
        window.addEventListener('online', online);
        window.addEventListener('offline', offline);
        return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
    }, [reload]);

    const book = data ?? EMPTY;
    const items = useMemo(() => buildMyDay(intakes, book.routine, now), [intakes, book.routine, now]);
    const quiet = isQuiet(now, settings.quietStart, settings.quietEnd);
    const waiting = items.find((i) => i.kind === 'pills' && (i.state === 'due' || i.state === 'late'));
    // Bedtime pills are often due in quiet hours: they come before the sleeping page.
    const sleeping = quiet && tab === 'today' && !waiting;

    const message = quiet ? undefined : events.find((e) =>
        readTitle(e.title).kind === 'message' && new Date(e.start_time) <= now && !acknowledged.includes(`${e.id}|${e.start_time}`));
    const messageText = message ? readTitle(message.title).text : null;
    useEffect(() => { if (messageText) speak(`${t('daybook:message.title')}. ${messageText}`); }, [messageText, t]);
    const acknowledge = () => {
        if (!message) return;
        const next = [...acknowledged, `${message.id}|${message.start_time}`].slice(-50);
        setAcknowledged(next);
        try { localStorage.setItem(ACK_KEY, JSON.stringify(next)); } catch { /* it stays quiet until the page reloads */ }
    };

    // The dose question comes by itself at its time, never in quiet hours.
    useEffect(() => {
        if (!waiting || !waiting.due || card || message) return;
        const before = asked.current.get(waiting.key);
        const timeToAsk = now >= waiting.due && !quiet && (!before || (before.times < 2 && now.getTime() - before.at >= ASK_AGAIN_MS));
        if (!reminder && !timeToAsk) return;
        asked.current.set(waiting.key, { at: now.getTime(), times: (before?.times ?? 0) + 1 });
        setCard({ kind: 'dose', key: waiting.key });
        if (reminder) onReminderShown();
        else speak(t('daybook:dose.ask', { name: itemName(t, waiting) }));
    }, [waiting, card, message, now, quiet, reminder, onReminderShown, t]);

    // Every page finds its own way back to Today.
    const [touched, setTouched] = useState(0);
    useEffect(() => {
        if (tab === 'today' || card || message) return;
        const id = setTimeout(() => { setTab('today'); setShopping(false); setSaid(null); }, BACK_TO_TODAY_MS);
        return () => clearTimeout(id);
    }, [tab, touched, card, message]);

    /** Saves, then reads the day again. The tick only shows once the server has it. */
    const save = async <T,>(action: () => Promise<T>): Promise<T | null> => {
        if (busy) return null;
        setBusy(true);
        try {
            const result = await action();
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
            void save(() => api.put(`/api/kiosk/day-book/routine/${item.routineId}`, { done: item.state !== 'done' }));
            return;
        }
        const kind = item.state === 'done' ? 'undo' : item.state === 'todo' ? 'early' : item.state === 'missed' ? 'missed' : 'dose';
        setCard({ kind, key: item.key });
    };
    const cardItem = card && card.kind !== 'call' ? items.find((i) => i.key === card.key) ?? null : null;
    const confirmDose = async () => {
        if (!cardItem) return;
        const path = card?.kind === 'undo' ? '/api/kiosk/day-book/intakes/undo' : '/api/kiosk/intakes/confirm';
        const ids = cardItem.intakes.filter((i) => (card?.kind === 'undo' ? i.status === 'taken' : i.status === 'pending')).map((i) => i.id);
        await save(() => api.post(path, { intake_ids: ids, source: props.source }));
        setCard(null);
    };

    const cornerTap = () => {
        const at = Date.now();
        taps.current = [...taps.current.filter((x) => at - x < FAMILY_TAPS_MS), at];
        if (taps.current.length >= FAMILY_TAPS) { taps.current = []; props.onFamily(); }
    };

    const name = props.recipientName;
    const strip = ((): string => {
        if (said) return said;
        if (sleeping) return t('daybook:say.sleep', { time: formatClock(new Date(`2000-01-01T${settings.quietEnd}:00`)), name });
        if (tab === 'notes') return t(shopping || book.notes.length === 0 ? 'daybook:say.shopping' : 'daybook:say.notes');
        if (tab !== 'today') return t(`daybook:say.${tab}`);
        const next = nextThing(items, events, now);
        const greeting = t(`daybook:say.${partOfDay(now.getHours())}`, { name });
        if (!next) return `${greeting} ${t('daybook:say.clear')}`;
        const what = next.item ? itemName(t, next.item) : next.event?.title ?? '';
        return `${greeting} ${t(next.word === 'late' ? 'daybook:say.late' : 'daybook:say.next', { what, time: formatClock(next.at) })}`;
    })();

    const page: PageProps = { data: book, now, weather: props.weather, offlineSince, say };
    const theme = sleeping || (quiet && tab === 'today') ? 'night' : settings.theme;

    return (
        <div className="daybook" data-theme={theme} data-look={settings.look} style={HERO} onPointerDown={() => setTouched((n) => n + 1)}>
            <main className="db-page">
                {data === null && offlineSince === null ? <p className="db-empty">{t('daybook:loading')}</p>
                    : sleeping ? <NightPage {...page} />
                        : tab === 'today' ? <TodayPage {...page} items={items} events={events} units={props.units} onItem={onItem} />
                            : tab === 'people' ? <PeoplePage {...page} canCall={settings.canCall} onCall={(person) => setCard({ kind: 'call', person })} onVisitor={props.onVisitor} />
                                : tab === 'health' ? <HealthPage {...page} name={name} units={props.units} onEmergency={props.onEmergency} />
                                    : tab === 'notes' ? (
                                        <NotesPage
                                            {...page}
                                            shopping={shopping}
                                            onShopping={(next) => { setShopping(next); setSaid(null); }}
                                            onTick={(item: BookShoppingItem) => void save(() => api.put(`/api/kiosk/day-book/shopping/${item.id}`, { checked: !item.is_checked }))}
                                            onAdd={async (item) => (await save(() => api.post<{ data: { id: string; already: boolean } }>('/api/kiosk/day-book/shopping', { name: item })))?.data ?? null}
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
                <button type="button" className="db-mic" onClick={props.onTalk}>
                    <Mic style={u(40)} aria-hidden="true" />
                    {sleeping ? t('daybook:whisper') : t('daybook:talk', { name: t('daybook:assistant') })}
                </button>
                <p className="db-say" aria-live="polite"><b>{t('daybook:assistant')}:</b> {strip}</p>
                <button type="button" className="db-help" onClick={props.onHelp} disabled={props.helpBusy}>
                    <Hand style={u(40)} aria-hidden="true" />{t('daybook:help')}
                </button>
            </footer>

            {message && messageText && (
                <Moment urgent icon={MessageSquare} title={t('daybook:message.title')} heading={messageText}>
                    <button type="button" className="db-btn big yes" onClick={acknowledge}><Check style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:message.ok')}</button>
                    <button type="button" className="db-btn big" onClick={() => speak(messageText)}><Volume2 style={u(44)} aria-hidden="true" />{t('daybook:message.again')}</button>
                </Moment>
            )}

            {!message && card?.kind === 'call' && (
                <Moment icon={Phone} title={card.person.name} heading={t('daybook:people.ask', { name: firstName(card.person.name) })}>
                    <a className="db-btn big yes" href={`tel:${(card.person.phone ?? '').replace(/[^\d+*#]/g, '')}`} onClick={() => setCard(null)}>
                        <Phone style={u(44)} aria-hidden="true" />{t('daybook:people.yes', { name: firstName(card.person.name) })}
                    </a>
                    <button type="button" className="db-btn big" onClick={() => setCard(null)}><X style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:people.no')}</button>
                </Moment>
            )}

            {!message && cardItem && card && card.kind !== 'call' && (
                <Moment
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
                    heading={card.kind === 'dose' ? t('daybook:dose.ask', { name: itemName(t, cardItem) })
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
        </div>
    );
};

const Moment: React.FC<{
    icon: typeof Bell; title: string; heading: string; urgent?: boolean; before?: React.ReactNode; text?: string; hint?: string; children: React.ReactNode;
}> = ({ icon: Icon, title, heading, urgent, before, text, hint, children }) => (
    <div className="db-veil" role="alertdialog" aria-modal="true" aria-label={heading}>
        <div className="db-moment" data-tone={urgent ? 'urgent' : 'now'}>
            <header><Icon style={u(46)} aria-hidden="true" /><span className="db-ellipsis">{title}</span></header>
            <div className="body">
                {before}
                <h2>{heading}</h2>
                {text && <p style={{ fontSize: 'calc(32 * var(--u))', marginBottom: 'calc(20 * var(--u))' }}>{text}</p>}
                <div className={React.Children.count(React.isValidElement<{ children?: React.ReactNode }>(children) && children.type === React.Fragment ? children.props.children : children) > 1 ? 'answers' : 'answers one'}>{children}</div>
                {hint && <p className="hint">{hint}</p>}
            </div>
        </div>
    </div>
);

export default DayBook;
