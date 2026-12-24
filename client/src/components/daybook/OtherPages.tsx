import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpenText, Check, ChevronLeft, ChevronRight, Clock, EyeOff, FileHeart, Hand, Moon, Phone, Plus, RadioTower, ShoppingBasket, Stethoscope, StickyNote, Sun, Sunset, TriangleAlert, UserRound, Volume2 } from 'lucide-react';
import { formatClock, intlLocale } from '../../i18n/format';
import { formatAmount } from '../../lib/medications';
import { formatVital, type UnitSystem } from '../../lib/units';
import { packPages, pillPeriod, readTitle, type BookPerson, type BookShoppingItem, type BookVisit, type PillPeriod } from '../../lib/dayBook';
import { InfoPage } from './MorePages';
import { dayMonth, firstName, medicineName, OfflineLine, PageHead, sameDay, u, usePages, useUpright, weekday, Who, type PageProps } from './shared';

/** Height of a medicine line in drawing pixels: its words wrap, they are never shortened. */
const medicineHeight = (name: string, how: string): number => Math.max(50, 32 * Math.max(Math.ceil(name.length / 19), Math.ceil(how.length / 21)) + 4);

const PERIODS: PillPeriod[] = ['morning', 'midday', 'evening', 'bedtime'];
const PERIOD_ICONS = { morning: Sun, midday: Sun, evening: Sunset, bedtime: Moon, prn: Clock };

// ── People ──
export const PeoplePage: React.FC<PageProps & { canCall: boolean; onCall: (person: BookPerson) => void; onVisitor: () => void }> = (props) => {
    const { t } = useTranslation('daybook');
    const { data, canCall } = props;
    const { shown, more } = usePages(data.people, useUpright() ? 5 : 6);
    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <h1>{t('daybook:people.title')}</h1>
                <p>{t(canCall ? 'daybook:people.canCall' : 'daybook:people.numbers')}</p>
                <button type="button" className="db-btn" onClick={props.onVisitor}><UserRound style={u(36)} aria-hidden="true" />{t('daybook:people.visiting')}</button>
            </div>
            {shown.length === 0 && <p className="db-empty">{t('daybook:people.empty')}</p>}
            <div className="db-people">
                {shown.map((person) => (
                    <div key={person.id} className={person.first ? 'db-card db-person first' : 'db-card db-person'}>
                        {person.avatar_url
                            ? <img className="db-photo" src={person.avatar_url} alt="" />
                            : <span className="db-photo" aria-hidden="true">{person.name.trim().charAt(0).toUpperCase()}</span>}
                        <div className="who">
                            <strong>{person.name}</strong>
                            <em className="db-ellipsis">{t(`daybook:people.roles.${person.category}`, { defaultValue: t('daybook:people.roles.other') })}</em>
                            {!canCall && <span className="number">{person.phone ?? t('daybook:people.noNumber')}</span>}
                        </div>
                        {canCall && person.phone && (
                            <button type="button" className="db-btn blue" onClick={() => props.onCall(person)}>
                                <Phone style={u(36)} aria-hidden="true" />{t('daybook:people.phone')}
                            </button>
                        )}
                    </div>
                ))}
                {more}
            </div>
        </>
    );
};

// ── Health: exactly what the family wrote down, never advice ──
export const HealthPage: React.FC<PageProps & { name: string; units: UnitSystem; onEmergency: () => void }> = (props) => {
    const { t } = useTranslation(['daybook', 'medications']);
    const { data, units } = props;
    const how = (m: PageProps['data']['medicines'][number], quantity?: number | string, unit?: string | null): string => [
        quantity !== undefined ? formatAmount(t, quantity, unit, m.form) : null,
        m.with_food === 'with' || m.with_food === 'without' ? t(`daybook:with.${m.with_food}`) : null,
        m.instructions,
    ].filter(Boolean).join(', ');

    type Line = { key: string; group: PillPeriod | 'prn'; name: string; how: string };
    const lines: Line[] = PERIODS.flatMap((group): Line[] => data.medicines.flatMap((m) => m.schedules
        .filter((s) => !m.prn && pillPeriod(Number(s.time.slice(0, 2))) === group)
        .map((s) => ({ key: `${m.id}-${s.time}`, group, name: medicineName(m.name, m.dosage), how: how(m, s.quantity, s.unit) }))));
    lines.push(...data.medicines.filter((m) => m.prn || m.schedules.length === 0)
        .map((m) => ({ key: m.id, group: 'prn' as const, name: medicineName(m.name, m.dosage), how: how(m) })));
    const pages = packPages(lines, (l, above) => medicineHeight(l.name, l.how) + (l.group === above?.group ? 0 : 50), 400, 326);
    const [at, setAt] = useState(0);
    const page = pages.length ? at % pages.length : 0;
    const shown = pages[page] ?? [];

    const changed = data.medicines.map((m) => m.updated_at).sort().pop();
    const low = data.medicines.find((m) => m.refill_soon);
    const reading = (type: 'bp' | 'weight') => data.vitals.find((v) => v.type === type);
    const readAloud = () => props.say([
        data.allergies.length ? `${t('daybook:health.allergies')} ${data.allergies.join(', ')}.` : '',
        ...[...PERIODS, 'prn' as const].map((g) => {
            const own = lines.filter((l) => l.group === g);
            return own.length ? `${t(`daybook:health.${g}`)}: ${own.map((l) => [l.name, l.how].filter(Boolean).join(', ')).join('; ')}.` : '';
        }),
    ].filter(Boolean).join(' '));

    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <h1>{t('daybook:health.title')}</h1>
                <p>{changed && t('daybook:health.subtitle', { name: props.name, date: dayMonth(new Date(changed)) })}</p>
            </div>
            <div className="db-allergy">
                <TriangleAlert style={u(40)} aria-hidden="true" />
                <span className="db-ellipsis"><b>{t('daybook:health.allergies')}</b> {data.allergies.length ? data.allergies.join(' · ') : t('daybook:health.noAllergies')}</span>
            </div>
            <div className="db-health">
                <div className="db-card db-meds">
                    {lines.length === 0 && <p className="db-empty">{t('daybook:health.empty')}</p>}
                    {shown.map((line, i) => {
                        const Icon = PERIOD_ICONS[line.group];
                        return (
                            <React.Fragment key={line.key}>
                                {line.group !== shown[i - 1]?.group && <h2><Icon style={u(32)} aria-hidden="true" />{t(`daybook:health.${line.group}`)}</h2>}
                                <div className="db-med"><b>{line.name}</b><span>{line.how}</span></div>
                            </React.Fragment>
                        );
                    })}
                    {pages.length > 1 && (
                        <button type="button" className="db-btn db-more" onClick={() => setAt(page + 1)}>
                            {t('daybook:more', { page: page + 1, pages: pages.length })}<ChevronRight style={u(36)} aria-hidden="true" />
                        </button>
                    )}
                </div>
                <div className="db-side">
                    {low && (
                        <div className="db-refill">
                            <small>{t('daybook:health.refill')}</small>
                            {low.days_left !== null ? t('daybook:health.daysLeft', { name: low.name, count: low.days_left }) : t('daybook:health.low', { name: low.name })}
                        </div>
                    )}
                    {(['bp', 'weight'] as const).map((type) => {
                        const v = reading(type);
                        if (!v) return null;
                        const at = new Date(v.measured_at);
                        return (
                            <div key={type} className="db-card db-reading">
                                <div>{t(`daybook:health.${type}`)}<strong>{type === 'bp' ? formatVital(type, Number(v.value), v.value2 === null ? null : Number(v.value2), units, intlLocale()).split(' ')[0] : formatVital(type, Number(v.value), null, units, intlLocale())}</strong></div>
                                <span>{sameDay(at, props.now) ? t('daybook:today') : dayMonth(at)}<br />{formatClock(at)}</span>
                            </div>
                        );
                    })}
                    <button type="button" className="db-btn blue" onClick={readAloud} disabled={lines.length === 0}><Volume2 style={u(38)} aria-hidden="true" />{t('daybook:health.read')}</button>
                    <button type="button" className="db-btn" onClick={props.onEmergency}><FileHeart style={u(38)} aria-hidden="true" />{t('daybook:health.emergency')}</button>
                </div>
            </div>
        </>
    );
};

/** Health on a tablet in a room with visitors: only the emergency sheet, which rescuers need. */
export const HiddenPage: React.FC<PageProps & { onEmergency: () => void }> = (props) => {
    const { t } = useTranslation('daybook');
    return (
        <>
            <PageHead {...props} />
            <div className="db-title"><h1>{t('daybook:health.title')}</h1></div>
            <div className="db-empty"><EyeOff style={u(100)} aria-hidden="true" /><b>{t('daybook:hidden.title')}</b><p>{t('daybook:hidden.hint')}</p>
                <button type="button" className="db-btn" onClick={props.onEmergency}><FileHeart style={u(38)} aria-hidden="true" />{t('daybook:health.emergency')}</button>
            </div>
        </>
    );
};

// ── Notes, with the shopping list behind its own button ──
interface NotesProps extends PageProps {
    shopping: boolean;
    onShopping: (open: boolean) => void;
    /** The open page of My information, or null (MorePages). */
    info: string | null;
    onInfo: (next: string | null) => void;
    onAdd: (name: string) => Promise<{ id: string; already: boolean } | null>;
    onUndoAdd: (id: string) => Promise<void>;
    onTick: (item: BookShoppingItem) => void;
    onShare: (visitId: string, section: string, hidden: boolean) => void;
}
export const NotesPage: React.FC<NotesProps> = (props) => {
    const { t } = useTranslation('daybook');
    const { shown, more } = usePages(props.data.notes, 4);
    const [doctor, setDoctor] = useState(false);
    const { visit } = props.data;
    if (props.shopping) return <ShoppingPage {...props} />;
    if (props.info) return <InfoPage {...props} open={props.info} onOpen={props.onInfo} />;
    if (doctor && visit) return <DoctorPage {...props} visit={visit} onBack={() => setDoctor(false)} />;
    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <h1>{t('daybook:notes.title')}</h1>
                <p />
                {visit && <button type="button" className="db-btn" onClick={() => setDoctor(true)}><Stethoscope style={u(38)} aria-hidden="true" />{t('daybook:doctor.button')}</button>}
                <button type="button" className="db-btn" onClick={() => props.onInfo('menu')}><BookOpenText style={u(38)} aria-hidden="true" />{t('daybook:info.title')}</button>
                <button type="button" className="db-btn" onClick={() => props.onShopping(true)}><ShoppingBasket style={u(38)} aria-hidden="true" />{t('daybook:notes.shopping')}</button>
            </div>
            <div className="db-notes">
                {shown.length === 0 && <p className="db-empty"><StickyNote style={u(80)} aria-hidden="true" />{t('daybook:notes.empty')}</p>}
                {shown.map((note) => (
                    <div key={note.id} className="db-card db-note">
                        <p><Who who={note.who} />{note.content}</p>
                        <small>{firstName(note.author_name)}, {sameDay(new Date(note.created_at), props.now) ? t('daybook:today') : dayMonth(new Date(note.created_at))}</small>
                    </div>
                ))}
                {more}
            </div>
            {props.data.notes.length > 0 && (
                <button type="button" className="db-btn blue" onClick={() => props.say(props.data.notes.map((n) => `${t('daybook:rows.note', { name: firstName(n.author_name) })} ${n.content}`).join(' '))}>
                    <Volume2 style={u(38)} aria-hidden="true" />{t('daybook:notes.read')}
                </button>
            )}
        </>
    );
};

/** The next doctor visit: the questions to bring, and the resident's own say over what is shared. */
const DoctorPage: React.FC<NotesProps & { visit: BookVisit; onBack: () => void }> = (props) => {
    const { t } = useTranslation('daybook');
    const { visit } = props;
    const { shown, more } = usePages(visit.items, useUpright() ? 3 : 4);
    const at = new Date(visit.visit_at);
    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <button type="button" className="db-btn" onClick={props.onBack}><ChevronLeft style={u(36)} aria-hidden="true" />{t('daybook:doctor.back')}</button>
                <h1>{t('daybook:doctor.title')}</h1>
            </div>
            <p><b>{t('daybook:doctor.subtitle', { name: visit.clinician, date: `${weekday(at)} ${dayMonth(at)}`, time: formatClock(at) })}</b></p>
            <div className="db-cols">
                <div className="db-side">
                    {visit.items.length === 0 && <p>{t('daybook:doctor.none')}</p>}
                    {shown.map((text, i) => <div key={i} className="db-card db-note" style={{ flex: 'none', minHeight: 'calc(76 * var(--u))' }}><p>{text}</p></div>)}
                    {more}
                    {visit.items.length > 0 && <button type="button" className="db-btn blue" onClick={() => props.say(visit.items.join('. '))}><Volume2 style={u(38)} aria-hidden="true" />{t('daybook:doctor.read')}</button>}
                </div>
                <div>
                    <p className="db-list-title">{t('daybook:doctor.share')}</p>
                    {visit.sections.map((section) => {
                        const hidden = visit.hidden.includes(section);
                        return (
                            <button key={section} type="button" role="checkbox" aria-checked={!hidden} className="db-check" data-state={hidden ? 'todo' : 'done'} onClick={() => props.onShare(visit.id, section, !hidden)}>
                                <span className="db-box">{!hidden && <Check style={u(36)} strokeWidth={4} aria-hidden="true" />}</span>
                                <span className="name">{t(`daybook:doctor.sections.${section}`)}</span>
                                <span className="when">{t(hidden ? 'daybook:doctor.out' : 'daybook:doctor.in')}</span>
                            </button>
                        );
                    })}
                    <p style={{ marginTop: 'calc(12 * var(--u))' }}>{t('daybook:doctor.hint')}</p>
                </div>
            </div>
        </>
    );
};

const USUAL = ['a', 'b', 'c', 'd', 'e', 'f'] as const;
const ShoppingPage: React.FC<NotesProps> = (props) => {
    const { t } = useTranslation('daybook');
    const { shown, more } = usePages(props.data.shopping, 6);
    const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
    useEffect(() => {
        if (!added) return;
        const id = setTimeout(() => setAdded(null), 30_000);
        return () => clearTimeout(id);
    }, [added]);
    const add = async (name: string) => {
        const result = await props.onAdd(name);
        if (!result) return;
        props.say(t(result.already ? 'daybook:shopping.already' : 'daybook:shopping.added', { name }));
        setAdded(result.already ? null : { id: result.id, name });
    };
    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <button type="button" className="db-btn" onClick={() => props.onShopping(false)}><ChevronLeft style={u(36)} aria-hidden="true" />{t('daybook:notes.title')}</button>
                <h1>{t('daybook:shopping.title')}</h1>
                <p>{t('daybook:shopping.toBuy', { count: props.data.shopping.filter((i) => !i.is_checked).length })}</p>
            </div>
            <div className="db-cols" style={{ marginTop: 0 }}>
                <div>
                    {shown.length === 0 && <p className="db-row">{t('daybook:shopping.empty')}</p>}
                    {shown.map((item) => (
                        <button key={item.id} type="button" role="checkbox" aria-checked={item.is_checked} className="db-check" data-state={item.is_checked ? 'done' : 'todo'} onClick={() => props.onTick(item)}>
                            <span className="db-box">{item.is_checked && <Check style={u(36)} strokeWidth={4} aria-hidden="true" />}</span>
                            <span className="name db-ellipsis">{item.name}</span>
                            <span className="when">{item.is_checked ? t('daybook:shopping.bought') : item.added_by_name ? firstName(item.added_by_name) : ''}</span>
                        </button>
                    ))}
                    {more}
                </div>
                <div>
                    <p><b>{t('daybook:shopping.usual')}</b></p>
                    <div className="db-usual">
                        {USUAL.map((key) => {
                            const name = t(`daybook:shopping.items.${key}`);
                            return <button key={key} type="button" className="db-btn" onClick={() => void add(name)}><Plus style={u(36)} strokeWidth={3} aria-hidden="true" />{name}</button>;
                        })}
                    </div>
                    {added && (
                        <div className="db-card db-undo" role="status">
                            {t('daybook:shopping.added', { name: added.name })}
                            <button type="button" className="db-btn" onClick={() => { void props.onUndoAdd(added.id); setAdded(null); }}>{t('daybook:shopping.undo')}</button>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
};

export const RadioPage: React.FC<PageProps> = (props) => {
    const { t } = useTranslation('daybook');
    return (
        <>
            <PageHead {...props} />
            <div className="db-empty"><RadioTower style={u(110)} aria-hidden="true" /><b>{t('daybook:radio.soon')}</b><p>{t('daybook:radio.hint')}</p></div>
        </>
    );
};

/** `ears`: whether Rex hears a call for help tonight. The page only promises what is true. */
export const NightPage: React.FC<PageProps & { ears: 'on' | 'failed' | 'off' }> = ({ data, now, offlineSince, ears }) => {
    const { t } = useTranslation('daybook');
    // The figures are read from the bed: AM and PM stand smaller beside them.
    const clock = new Intl.DateTimeFormat(intlLocale(), { hour: 'numeric', minute: '2-digit' }).formatToParts(now);
    // After midnight the coming morning is already today.
    const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() >= 12 ? 1 : 0));
    const first = data.upcoming.filter((e) => sameDay(new Date(e.start_time), morning) && readTitle(e.title).kind === null).slice(0, 3);
    return (
        <>
            <OfflineLine since={offlineSince} />
            <div className="db-night">
                <div>
                    <p className="db-part">{t('daybook:part.night')}</p>
                    <p className="db-clock">{clock.filter((x) => x.type !== 'dayPeriod').map((x) => x.value).join('').trim()}<small>{clock.find((x) => x.type === 'dayPeriod')?.value}</small></p>
                    <p className="db-part">{weekday(now)}</p>
                    <p className="db-date">{dayMonth(now)}</p>
                </div>
                <div>
                    <h1>{t('daybook:night.title')}</h1>
                    {morning.getDate() !== now.getDate() && (
                        <div className="db-card">
                            <b>{t('daybook:night.tomorrow', { day: weekday(morning) })}</b>
                            {first.length === 0 && <p>{t('daybook:night.nothing')}</p>}
                            {first.map((e) => <p key={`${e.id}-${e.start_time}`} className="db-ellipsis">{formatClock(e.start_time)}  <Who who={e.who} />{e.title}</p>)}
                        </div>
                    )}
                    <div className="db-row" style={{ color: 'var(--quiet)' }}><Hand style={u(44)} aria-hidden="true" /><div>{t(ears === 'on' ? 'daybook:night.listening' : ears === 'failed' ? 'daybook:night.deaf' : 'daybook:night.help')}</div></div>
                </div>
            </div>
        </>
    );
};
