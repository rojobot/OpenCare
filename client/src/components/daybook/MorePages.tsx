import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ListChecks, UserRound, Volume2 } from 'lucide-react';
import { formatClock } from '../../i18n/format';
import { packPages, readTitle, type BookEvent, type BookList } from '../../lib/dayBook';
import { dayMonth, dayName, firstName, PageHead, sameDay, u, usePages, useUpright, weekday, Who, type PageProps } from './shared';

/** How many lines a text takes once it has wrapped: words here are never cut short. */
const lines = (text: string, perLine: number): number => (text ? Math.ceil(text.length / perLine) : 0);

const More: React.FC<{ page: number; pages: number; onNext: () => void }> = ({ page, pages, onNext }) => {
    const { t } = useTranslation('daybook');
    return pages > 1 ? (
        <button type="button" className="db-btn db-more" onClick={onNext}>
            {t('daybook:more', { page: page + 1, pages })}<ChevronRight style={u(36)} aria-hidden="true" />
        </button>
    ) : null;
};

const Read: React.FC<{ onClick: () => void }> = ({ onClick }) => {
    const { t } = useTranslation('daybook');
    return <button type="button" className="db-btn blue" onClick={onClick}><Volume2 style={u(38)} aria-hidden="true" />{t('daybook:info.read')}</button>;
};

// ── Coming up: the next two weeks, day by day ──
export const ComingUpPage: React.FC<PageProps & { events: BookEvent[]; onBack: () => void }> = (props) => {
    const { t } = useTranslation('daybook');
    const { data, now } = props;
    const upright = useUpright();
    const [at, setAt] = useState(0);
    const coming = [...props.events.filter((e) => new Date(e.end_time ?? e.start_time) >= now), ...data.upcoming].filter((e) => readTitle(e.title).kind === null);
    const day = (e: BookEvent): string => dayName(t, new Date(e.start_time), now);
    const extra = (e: BookEvent): string => [
        e.location, e.members?.length ? t('daybook:coming.with', { names: e.members.map((m) => firstName(m.name)).join(', ') }) : null,
    ].filter(Boolean).join(' · ');
    const room = upright ? 780 : 490;
    const pages = packPages(coming, (e, above) => (above && day(above) === day(e) ? 0 : 52)
        + Math.max(62, 36 * lines(e.title, upright ? 28 : 42) + 32 * lines(extra(e), upright ? 34 : 50) + 18), room, room - 74);
    const page = pages.length ? at % pages.length : 0;
    const shown = pages[page] ?? [];
    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <button type="button" className="db-btn" onClick={props.onBack}><ChevronLeft style={u(36)} aria-hidden="true" />{t('daybook:tabs.today')}</button>
                <h1>{t('daybook:coming.title')}</h1>
                <p />
                {coming.length > 0 && <Read onClick={() => props.say(shown.map((e) => `${day(e)}, ${formatClock(e.start_time)}: ${[e.who ? `${e.who.name}, ${e.title}` : e.title, extra(e)].filter(Boolean).join(', ')}.`).join(' '))} />}
            </div>
            <div className="db-long">
                {coming.length === 0 && <p className="db-empty">{t('daybook:coming.none')}</p>}
                {shown.map((e, i) => (
                    <React.Fragment key={`${e.id}-${e.start_time}`}>
                        {(i === 0 || day(shown[i - 1]) !== day(e)) && <h2>{day(e)}</h2>}
                        <div className="db-line"><strong>{formatClock(e.start_time)}</strong><div><b><Who who={e.who} />{e.title}</b>{extra(e) && <span>{extra(e)}</span>}</div></div>
                    </React.Fragment>
                ))}
            </div>
            <More page={page} pages={pages.length} onNext={() => setAt(page + 1)} />
        </>
    );
};

// ── My information: who and where I am, then the lists the family wrote ──
interface InfoProps extends PageProps {
    /** 'menu', 'me', or the id of a list. */
    open: string;
    onOpen: (next: string | null) => void;
}
export const InfoPage: React.FC<InfoProps> = (props) => {
    const { t } = useTranslation('daybook');
    const { data, open } = props;
    const menu = usePages([{ id: 'me', title: t('daybook:info.me') }, ...data.lists], useUpright() ? 7 : 8);
    const list = data.lists.find((l) => l.id === open);
    if (open === 'me') return <AboutMe {...props} />;
    if (list) return <ListPage key={list.id} {...props} list={list} />;
    return (
        <>
            <PageHead {...props} />
            <div className="db-title">
                <button type="button" className="db-btn" onClick={() => props.onOpen(null)}><ChevronLeft style={u(36)} aria-hidden="true" />{t('daybook:notes.title')}</button>
                <h1>{t('daybook:info.title')}</h1>
            </div>
            <div className="db-menu">
                {menu.shown.map((item) => (
                    <button key={item.id} type="button" className="db-btn" onClick={() => props.onOpen(item.id)}>
                        {item.id === 'me' ? <UserRound style={u(44)} aria-hidden="true" /> : <ListChecks style={u(44)} aria-hidden="true" />}<span>{item.title}</span>
                    </button>
                ))}
                {menu.more}
            </div>
        </>
    );
};

const InfoTitle: React.FC<{ title: string; onBack: () => void; onRead: () => void }> = ({ title, onBack, onRead }) => {
    const { t } = useTranslation('daybook');
    return (
        <div className="db-title">
            <button type="button" className="db-btn" onClick={onBack}><ChevronLeft style={u(36)} aria-hidden="true" />{t('daybook:info.back')}</button>
            <h1 className="wrap">{title}</h1>
            <Read onClick={onRead} />
        </div>
    );
};

const AboutMe: React.FC<InfoProps> = (props) => {
    const { t } = useTranslation('daybook');
    const { me, people } = props.data;
    const contact = (category: string): string | null => {
        const person = people.find((p) => p.category === category);
        return person ? [person.name, person.phone].filter(Boolean).join(', ') : null;
    };
    const facts = [
        { key: 'name', value: me.name }, { key: 'address', value: me.address }, { key: 'phone', value: me.phone },
        { key: 'doctor', value: contact('doctor') }, { key: 'pharmacy', value: contact('pharmacy') },
    ].filter((fact) => fact.value);
    return (
        <>
            <PageHead {...props} />
            <InfoTitle title={t('daybook:info.me')} onBack={() => props.onOpen('menu')} onRead={() => props.say(facts.map((f) => `${t(`daybook:info.${f.key}`)}: ${f.value}.`).join(' '))} />
            <div className="db-long">
                {facts.map(({ key, value }) => <div key={key} className="db-line big"><strong>{t(`daybook:info.${key}`)}</strong><div><b>{value}</b></div></div>)}
            </div>
        </>
    );
};

const ListPage: React.FC<InfoProps & { list: BookList }> = (props) => {
    const { t } = useTranslation('daybook');
    const { list, now } = props;
    const upright = useUpright();
    const [at, setAt] = useState(0);
    const perLine = upright ? 48 : 68;
    const room = upright ? 730 : 440;
    const pages = packPages(list.items, (item) => 36 * lines(item.text, item.date ? perLine - 16 : perLine) + 33 * lines(item.detail, item.date ? perLine - 16 : perLine) + 26, room, room - 74);
    const page = pages.length ? at % pages.length : 0;
    const shown = pages[page] ?? [];
    const on = (date: string): string => { const d = new Date(`${date}T12:00:00`); return `${weekday(d)}, ${dayMonth(d)}`; };
    const changed = new Date(list.updated_at);
    return (
        <>
            <PageHead {...props} />
            <InfoTitle title={list.title} onBack={() => props.onOpen('menu')}
                onRead={() => props.say(shown.map((i) => [i.date && on(i.date), i.text, i.detail].filter(Boolean).join(', ')).join('. '))} />
            <div className="db-long">
                {shown.map((item, i) => (
                    <div key={i} className="db-line">
                        <div><b>{item.text}</b>{item.detail && <span>{item.detail}</span>}</div>
                        {item.date && <em>{on(item.date)}</em>}
                    </div>
                ))}
            </div>
            <More page={page} pages={pages.length} onNext={() => setAt(page + 1)} />
            {list.updated_by_name && <p className="db-foot">{t('daybook:info.changed', { name: firstName(list.updated_by_name), date: sameDay(changed, now) ? t('daybook:today') : dayMonth(changed) })}</p>}
        </>
    );
};
