import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ChevronRight, Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Moon, Sun } from 'lucide-react';
import { formatClock, intlLocale } from '../../i18n/format';
import { pageOf, partOfDay, type DayBookData, type DayItem, type Owner } from '../../lib/dayBook';

export interface BookWeather { temp: number; code: number; isDay: boolean; high: number; low: number; feelsLikeC: number; dayCode: number }

/** What every page gets. */
export interface PageProps {
    data: DayBookData;
    now: Date;
    weather: BookWeather | null;
    offlineSince: Date | null;
    /** Shows the words in the talk strip and reads them out loud. */
    say: (text: string) => void;
    /** On a shared tablet, on pages about one person: the two names to choose from. */
    switcher?: React.ReactNode;
}

/** An SVG size in drawing pixels, so that icons scale with the page. */
export const u = (px: number): React.CSSProperties => ({ width: `calc(${px} * var(--u))`, height: `calc(${px} * var(--u))` });

export const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name;
export const weekday = (date: Date): string => {
    const text = new Intl.DateTimeFormat(intlLocale(), { weekday: 'long' }).format(date);
    return text.charAt(0).toUpperCase() + text.slice(1);
};
export const dayMonth = (date: Date): string => new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'long' }).format(date);
export const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
/** "Today", "Tomorrow", "Friday", then "Friday, 8 January" once a weekday alone could mean two days. */
export function dayName(t: TFunction, date: Date, now: Date): string {
    const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((midnight(date) - midnight(now)) / 86_400_000);
    if (days === 0) return t('daybook:today');
    if (days === 1) return t('daybook:tomorrow');
    return days < 7 ? weekday(date) : `${weekday(date)}, ${dayMonth(date)}`;
}
/** A strength never breaks across lines: "2.5 mg" stays in one piece. */
export const medicineName = (name: string, dosage: string | null): string => [name, dosage?.replace(/\s+/g, '\u00a0')].filter(Boolean).join(' ');
export const itemName = (t: TFunction, item: DayItem): string => item.title ?? t(`daybook:pills.${item.period}`);

/** "Joan: Morning pills", on a tablet shared by two. */
export const ownedName = (t: TFunction, item: DayItem): string => (item.who ? `${item.who.name}: ${itemName(t, item)}` : itemName(t, item));
/** The name in front of a line. The colour only repeats it. */
export const Who: React.FC<{ who?: Owner }> = ({ who }) => (who ? <em className="db-who" data-who={who.at}>{who.name}</em> : null);

export const weatherKey = (code: number): string => {
    if (code === 0) return 'clear';
    if (code <= 2) return 'partlyCloudy';
    if (code === 45 || code === 48) return 'fog';
    if (code >= 51 && code <= 57) return 'drizzle';
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    return code >= 95 ? 'storm' : 'cloudy';
};
export const WeatherIcon: React.FC<{ weather: BookWeather; size: number }> = ({ weather, size }) => {
    const icons = { clear: weather.isDay ? Sun : Moon, partlyCloudy: CloudSun, cloudy: Cloud, fog: CloudFog, drizzle: CloudDrizzle, rain: CloudRain, snow: CloudSnow, storm: CloudLightning };
    const Icon = icons[weatherKey(weather.code) as keyof typeof icons];
    return <Icon style={u(size)} aria-hidden="true" />;
};

export const OfflineLine: React.FC<{ since: Date | null }> = ({ since }) => {
    const { t } = useTranslation('daybook');
    return since ? <p className="db-offline" role="status">{t('daybook:offline', { time: formatClock(since) })}</p> : null;
};

/** The thin line on top of every page but Today: never lose track of the day. */
export const PageHead: React.FC<Pick<PageProps, 'now' | 'weather' | 'offlineSince' | 'switcher'>> = ({ now, weather, offlineSince, switcher }) => {
    const { t } = useTranslation('daybook');
    return (
        <>
            <div className={switcher ? 'db-head two' : 'db-head'}>
                {switcher}
                {t(`daybook:dayPart.${partOfDay(now.getHours())}`, { day: weekday(now), time: formatClock(now) })}
                {weather && <span><WeatherIcon weather={weather} size={38} />{Math.round(weather.temp)}° {t(`daybook:weather.${weatherKey(weather.code)}`)}</span>}
            </div>
            <OfflineLine since={offlineSince} />
        </>
    );
};

/** True when the tablet stands upright: less room beside, more below. */
export function useUpright(): boolean {
    const [upright, setUpright] = useState(() => window.matchMedia('(orientation: portrait)').matches);
    useEffect(() => {
        const media = window.matchMedia('(orientation: portrait)');
        const change = () => setUpright(media.matches);
        media.addEventListener('change', change);
        return () => media.removeEventListener('change', change);
    }, []);
    return upright;
}

/** Pages instead of scrolling. Returns what fits and the button for the rest. */
export function usePages<T>(items: T[], size: number, each?: number): { shown: T[]; more: React.ReactElement | null } {
    const { t } = useTranslation('daybook');
    const [at, setAt] = useState(0);
    const { shown, pages, page } = pageOf(items, size, at, each);
    return {
        shown,
        more: pages > 1 ? (
            <button type="button" className="db-btn db-more" onClick={() => setAt(page + 1)}>
                {t('daybook:more', { page: page + 1, pages })}
                <ChevronRight style={u(36)} aria-hidden="true" />
            </button>
        ) : null,
    };
}
