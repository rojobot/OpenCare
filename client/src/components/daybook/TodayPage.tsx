import React from 'react';
import { useTranslation } from 'react-i18next';
import { BellRing, CalendarDays, Check, ChevronRight, CircleCheck, Shirt, StickyNote, UserRound, UtensilsCrossed } from 'lucide-react';
import { formatClock, intlLocale } from '../../i18n/format';
import { formatVital, type UnitSystem } from '../../lib/units';
import { clothing, nextThing, partOfDay, readTitle, type BookEvent, type DayItem } from '../../lib/dayBook';
import { dayName, firstName, itemName, OfflineLine, ownedName, sameDay, u, usePages, useUpright, weatherKey, weekday, WeatherIcon, Who, type PageProps } from './shared';

interface TodayProps extends PageProps {
    items: DayItem[];
    events: BookEvent[];
    units: UnitSystem;
    onItem: (item: DayItem) => void;
    onComing: () => void;
}

const TodayPage: React.FC<TodayProps> = ({ data, now, weather, offlineSince, items, events, units, onItem, onComing }) => {
    const { t } = useTranslation(['daybook', 'common']);
    const next = nextThing(items, events, now);
    const later = data.upcoming.filter((e) => readTitle(e.title).kind === null);
    // With nothing left today, the big card already shows the first of these.
    const upcoming = next ? later : later.slice(1);
    const wear = weather ? clothing(weather.feelsLikeC, weather.dayCode) : null;

    const rows = [
        ...events.filter((e) => e !== next?.event && readTitle(e.title).kind === null && new Date(e.end_time ?? e.start_time) >= now)
            .map((e) => ({ key: `e-${e.id}`, icon: e.category === 'medical' ? CalendarDays : UserRound, bold: formatClock(e.start_time), text: e.title, who: e.who })),
        ...events.filter((e) => readTitle(e.title).kind === 'dinner')
            .map((e) => ({ key: `d-${e.id}`, icon: UtensilsCrossed, bold: t('daybook:rows.dinner'), text: readTitle(e.title).text, who: e.who })),
        ...events.filter((e) => readTitle(e.title).kind === 'note')
            .map((e) => ({ key: `n-${e.id}`, icon: StickyNote, bold: t('daybook:rows.noteOnly'), text: readTitle(e.title).text, who: e.who })),
        ...data.notes.map((n) => ({ key: n.id, icon: StickyNote, bold: t('daybook:rows.note', { name: firstName(n.author_name) }), text: n.content, who: n.who })),
        ...upcoming.slice(0, 3).map((e) => {
            const at = new Date(e.start_time);
            return { key: `u-${e.id}-${e.start_time}`, icon: CalendarDays, bold: `${dayName(t, at, now)}, ${formatClock(at)}:`, text: e.title, who: e.who };
        }),
    ];
    const perPage = useUpright() ? 1 : 2;
    const rowPages = usePages(rows, perPage, perPage);
    // Done items leave the first page as soon as the list is too long for it.
    const fits = items.length <= 5;
    const dayPages = usePages(fits ? items : [...items.filter((i) => i.state !== 'done'), ...items.filter((i) => i.state === 'done')], 5);

    // The latest of today, for each person.
    const sugars = data.vitals.filter((v) => v.type === 'glucose' && sameDay(new Date(v.measured_at), now)).filter((v, i, all) => all.findIndex((x) => x.who?.id === v.who?.id) === i);
    const nextName = next ? (next.item ? ownedName(t, next.item) : next.event?.title ?? '') : '';
    const minutes = next ? Math.round((next.at.getTime() - now.getTime()) / 60_000) : 0;

    const when = (item: DayItem): string => {
        if (item.state === 'done') return t('daybook:myDay.done', { time: formatClock(item.doneAt) });
        if (!item.due) return t('daybook:myDay.anytime');
        const time = formatClock(item.due);
        if (item.state === 'missed' || item.state === 'late' || item.state === 'due') return t(`daybook:myDay.${item.state}`, { time });
        return item.key === next?.item?.key ? t('daybook:myDay.next', { time }) : time;
    };

    return (
        <>
            <section className="db-orient">
                <div>
                    <h1 className="db-day">{weekday(now)}</h1>
                    <p className="db-part">{t(`daybook:part.${partOfDay(now.getHours())}`)}, {formatClock(now)}</p>
                    <p className="db-date">{new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(now)}</p>
                </div>
                {weather && (
                    <div className="db-weather">
                        <WeatherIcon weather={weather} size={84} />
                        <div>
                            <p className="db-temp">{Math.round(weather.temp)}°</p>
                            <p>{t(`daybook:weather.${weatherKey(weather.code)}`)}</p>
                            <p className="db-range">{t('daybook:range', { high: Math.round(weather.high), low: Math.round(weather.low) })}</p>
                        </div>
                    </div>
                )}
                {sugars.map((sugar) => (
                    <div key={sugar.who?.id ?? ''} className="db-card db-sugar">
                        <b>{sugar.who ? `${sugar.who.name}, ${t('daybook:sugar').toLowerCase()}` : t('daybook:sugar')}</b>
                        <strong>{formatVital('glucose', Number(sugar.value), null, units, intlLocale()).split(' ')[0]}</strong>
                        <small>{t('daybook:today')} {formatClock(sugar.measured_at)}</small>
                    </div>
                ))}
            </section>
            {wear && <p className="db-wear"><Shirt style={u(32)} aria-hidden="true" />{t(`daybook:wear.${wear.wear}`)}{wear.also && ` ${t(`daybook:wear.${wear.also}`)}`}</p>}
            <OfflineLine since={offlineSince} />

            <section className="db-cols">
                <div>
                    {next ? (
                        <button type="button" className="db-next" disabled={!next.item} style={{ opacity: 1 }} onClick={() => next.item && onItem(next.item)}>
                            <BellRing style={u(64)} aria-hidden="true" />
                            <span>
                                <small>{t(`daybook:next.${next.word}`)}</small>
                                <strong>{nextName}</strong>
                                {minutes > 0 && minutes <= 60
                                    ? t('daybook:next.in', { time: formatClock(next.at), minutes })
                                    : t('daybook:next.at', { time: formatClock(next.at) })}
                            </span>
                        </button>
                    ) : later[0] ? (
                        <button type="button" className="db-next clear" onClick={onComing}>
                            <CircleCheck style={u(64)} aria-hidden="true" />
                            <span>
                                <small>{t('daybook:next.then')}</small>
                                <strong>{later[0].title}</strong>
                                {t('daybook:next.dayAt', { day: dayName(t, new Date(later[0].start_time), now), time: formatClock(later[0].start_time) })}
                            </span>
                        </button>
                    ) : (
                        <div className="db-next clear"><CircleCheck style={u(64)} aria-hidden="true" /><strong>{t('daybook:next.nothing')}</strong></div>
                    )}
                    {rowPages.shown.map(({ key, icon: Icon, bold, text, who }) => (
                        <div key={key} className="db-row"><Icon style={u(44)} aria-hidden="true" /><div><Who who={who} /><b>{bold}</b> {text}</div></div>
                    ))}
                    <div className="db-two">
                        {rowPages.more}
                        <button type="button" className="db-btn db-more" onClick={onComing}>{t('daybook:coming.title')}<ChevronRight style={u(36)} aria-hidden="true" /></button>
                    </div>
                </div>
                <div>
                    <h2 className="db-list-title">
                        {t(items.some((i) => i.who) ? 'daybook:who.day' : 'daybook:myDay.title')}
                        {items.length > 0 && <span>{t('daybook:myDay.count', { done: items.filter((i) => i.state === 'done').length, total: items.length })}</span>}
                    </h2>
                    {items.length === 0 && <p className="db-row">{t('daybook:myDay.empty')}</p>}
                    {dayPages.shown.map((item) => (
                        <button
                            key={item.key}
                            type="button"
                            role="checkbox"
                            aria-checked={item.state === 'done'}
                            className="db-check"
                            data-state={item.state === 'todo' && item.key === next?.item?.key ? 'next' : item.state}
                            onClick={() => onItem(item)}
                        >
                            <span className="db-box">{item.state === 'done' && <Check style={u(36)} strokeWidth={4} aria-hidden="true" />}</span>
                            <span className="name db-ellipsis"><Who who={item.who} />{itemName(t, item)}</span>
                            <span className="when">{when(item)}</span>
                        </button>
                    ))}
                    {dayPages.more}
                </div>
            </section>
        </>
    );
};

export default TodayPage;
