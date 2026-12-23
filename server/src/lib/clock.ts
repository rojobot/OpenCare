import { intlLocale, type Lang } from './i18n';

/** "HH:MM" as people write it in that language: "17:30", "5:30 PM". */
export const formatClockIn = (lang: Lang, time: string): string =>
    new Intl.DateTimeFormat(intlLocale(lang), { hour: 'numeric', minute: '2-digit' }).format(new Date(`2000-01-01T${time.slice(0, 5)}:00`));
