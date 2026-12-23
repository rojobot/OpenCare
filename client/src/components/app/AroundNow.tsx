import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Users } from 'lucide-react';
import { api } from '../../lib/api';
import { intlLocale } from '../../i18n/format';
import { useAuth } from '../../contexts/AuthContext';
import { useCircle } from '../../contexts/CircleContext';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';

/** "You, Anna and Tom". ListFormat is newer than the project's TypeScript library setting. */
const joinNames = (names: string[]): string => {
    const { ListFormat } = Intl as unknown as { ListFormat?: new (locale: string, options: { type: 'conjunction' }) => { format: (list: string[]) => string } };
    return ListFormat ? new ListFormat(intlLocale(), { type: 'conjunction' }).format(names) : names.join(', ');
};

/** Header: "You and Anna are here". Opens Who's around. Says nothing when you are alone. */
export const AroundNow: React.FC = () => {
    const { t } = useTranslation('around');
    const { user } = useAuth();
    const { activeCircle } = useCircle();
    const [names, setNames] = useState<string[]>([]);
    const load = useCallback(async () => {
        try {
            const res = await api.get<{ data?: { user_id: string; name: string }[] }>('/api/around/now');
            setNames(Array.isArray(res.data) ? res.data.filter((p) => p.user_id !== user?.id).map((p) => p.name.trim().split(/\s+/)[0]) : []);
        } catch {
            setNames([]);
        }
    }, [user?.id]);
    useEffect(() => { if (activeCircle?.id) void load(); }, [load, activeCircle?.id]);
    useWebSocketUpdates('around', () => void load());
    if (names.length === 0) return null;
    const who = names.length > 2 ? [t('around:you'), names[0], t('around:others', { count: names.length - 1 })] : [t('around:you'), ...names];
    const text = t('around:here', { names: joinNames(who) });
    return (
        <Link to="/around" title={text} aria-label={text} className="flex min-h-9 items-center gap-2 rounded-input px-2 text-caption text-foreground hover:bg-surface-2">
            <Users className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="hidden sm:inline">{text}</span>
            <span className="sm:hidden" aria-hidden="true">{names.length + 1}</span>
        </Link>
    );
};
