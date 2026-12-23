import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link2, LogOut, MonitorSmartphone, Tablet } from 'lucide-react';
import { api } from '../lib/api';
import { formatClock } from '../i18n/format';
import { day } from '../lib/visitSummary';
import { useAuth } from '../contexts/AuthContext';
import { useCircle } from '../contexts/CircleContext';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { Badge, Button, Card, CardContent } from '../components/ui';

interface Device { id: string; device: string; last_used_at: string; current: boolean }
interface Person { user_id: string; name: string; role: string; online: boolean; devices: Device[] }
interface AroundData {
    people: Person[];
    tablets: { id: string; name: string; kind: string; last_seen_at: string | null }[];
    tablet_online: boolean;
    links: { id: string; display_name: string; role_label: string | null; expires_at: string | null; last_used_at: string | null }[];
}

/** Who's around: who is here now, on what, and everything else that can look in. */
const Around: React.FC = () => {
    const { t } = useTranslation(['around', 'common']);
    const { user, logout } = useAuth();
    const { activeCircle } = useCircle();
    const [data, setData] = useState<AroundData | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const load = useCallback(async () => {
        try {
            const res = await api.get<{ data?: AroundData }>('/api/around');
            if (Array.isArray(res.data?.people)) setData(res.data);
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
        }
    }, [t]);
    useEffect(() => { void load(); }, [load, activeCircle?.id]);
    useWebSocketUpdates('around', () => void load());

    const when = (at: string | null) => (at ? t('around:lastUsed', { date: day(at), time: formatClock(at) }) : t('around:neverUsed'));
    const isAdmin = data?.people.find((p) => p.user_id === user?.id)?.role === 'admin';
    const signOut = async (person: Person, device: Device) => {
        if (!window.confirm(t('around:confirm', { name: person.name, device: device.device || t('around:unknown') }))) return;
        if (device.current) { logout(); return; }
        setBusy(true);
        setError('');
        try {
            await api.post(`/api/around/devices/${device.id}/sign-out`, {});
            await load();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="mx-auto max-w-3xl space-y-4">
            <div><h1 className="text-h1 text-foreground">{t('around:title')}</h1><p className="text-caption text-muted-foreground">{t('around:intro')}</p></div>
            {error && <p role="alert" className="rounded-input bg-destructive/10 p-3 text-caption text-destructive">{error}</p>}
            {data?.people.map((person) => (
                <Card key={person.user_id}>
                    <CardContent className="space-y-3 p-5">
                        <div className="flex items-center gap-3">
                            <h2 className="flex-1 text-h3 text-foreground">{person.name}{person.user_id === user?.id ? ` (${t('around:you')})` : ''}</h2>
                            <Badge variant={person.online ? 'success' : 'secondary'}>{t(person.online ? 'around:now' : 'around:away')}</Badge>
                        </div>
                        {person.devices.length === 0 && <p className="text-caption text-muted-foreground">{t('around:noDevices')}</p>}
                        {person.devices.map((device) => (
                            <div key={device.id} className="flex items-center gap-3">
                                <MonitorSmartphone className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <div className="min-w-0 flex-1"><p className="truncate text-body-sm text-foreground">{device.device || t('around:unknown')}{device.current ? `, ${t('around:thisDevice')}` : ''}</p><p className="text-micro text-muted-foreground">{when(device.last_used_at)}</p></div>
                                {(isAdmin || person.user_id === user?.id) && <Button variant="ghost" disabled={busy} onClick={() => void signOut(person, device)}><LogOut className="mr-2 h-4 w-4" aria-hidden="true" />{t('around:signOut')}</Button>}
                            </div>
                        ))}
                    </CardContent>
                </Card>
            ))}
            {data && (
                <Card>
                    <CardContent className="space-y-3 p-5">
                        <h2 className="text-h3 text-foreground">{t('around:tablets')}</h2>
                        {data.tablets.length === 0 && <p className="text-caption text-muted-foreground">{t('around:noTablets')}</p>}
                        {data.tablets.map((tablet) => (
                            <div key={tablet.id} className="flex items-center gap-3"><Tablet className="h-5 w-5 text-muted-foreground" aria-hidden="true" /><div><p className="text-body-sm text-foreground">{tablet.name}</p><p className="text-micro text-muted-foreground">{when(tablet.last_seen_at)}</p></div></div>
                        ))}
                        <h2 className="pt-2 text-h3 text-foreground">{t('around:links')}</h2>
                        {data.links.length === 0 && <p className="text-caption text-muted-foreground">{t('around:noLinks')}</p>}
                        {data.links.map((link) => (
                            <div key={link.id} className="flex items-center gap-3"><Link2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" /><div><p className="text-body-sm text-foreground">{[link.display_name, link.role_label].filter(Boolean).join(', ')}</p><p className="text-micro text-muted-foreground">{when(link.last_used_at)}{link.expires_at ? `. ${t('around:until', { date: day(link.expires_at) })}` : ''}</p></div></div>
                        ))}
                        <p className="text-micro text-muted-foreground">{t('around:where')}</p>
                    </CardContent>
                </Card>
            )}
        </div>
    );
};

export default Around;
