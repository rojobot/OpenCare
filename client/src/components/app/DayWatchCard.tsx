import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sunrise } from 'lucide-react';
import { api } from '../../lib/api';
import { useCircle } from '../../contexts/CircleContext';
import { Button, Card, CardContent, Input } from '../ui';

interface Watch {
    routine_alerts: boolean; routine_minutes: number; checkin: boolean; checkin_time: string; answer_minutes: number; tablet_alerts: boolean;
    email: boolean; member_ids: string[]; away_from: string | null; away_to: string | null;
}
type Answer = { success: boolean; data?: { settings?: Watch; can_email?: boolean } };
const PATH = '/api/day-watch';

/** Settings, admins: alerts for the resident's routine, and the morning "Are you all right?". */
const DayWatchCard: React.FC = () => {
    const { t } = useTranslation(['daywatch', 'common']);
    const { activeCircle } = useCircle();
    const [watch, setWatch] = useState<Watch | null>(null);
    const [canEmail, setCanEmail] = useState(false);
    const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

    useEffect(() => {
        if (!activeCircle?.id) return;
        let current = true;
        Promise.all([api.get<Answer>(PATH), api.get<{ data?: { members?: { id: string; name: string; role: string }[] } }>(`/api/circles/${activeCircle.id}`)])
            .then(([settings, circle]) => {
                if (!current) return;
                setWatch(settings.data?.settings ?? null);
                setCanEmail(settings.data?.can_email === true);
                setMembers((circle.data?.members ?? []).filter((m) => m.role !== 'neighbor' && m.role !== 'viewer'));
            })
            .catch(() => { if (current) setMessage({ ok: false, text: t('common:states.error') }); });
        return () => { current = false; };
    }, [activeCircle?.id, t]);

    if (!watch) return null;
    const change = (patch: Partial<Watch>) => { setWatch({ ...watch, ...patch }); setMessage(null); };
    const save = async () => {
        setBusy(true);
        try {
            const res = await api.put<Answer>(PATH, watch);
            if (res.data?.settings) setWatch(res.data.settings);
            setMessage({ ok: true, text: t('daywatch:saved') });
        } catch (err: unknown) {
            setMessage({ ok: false, text: err instanceof Error ? err.message : t('common:states.error') });
        } finally {
            setBusy(false);
        }
    };
    const check = (key: 'routine_alerts' | 'checkin' | 'tablet_alerts' | 'email', disabled = false) => (
        <label className="flex items-start gap-3 text-caption text-foreground">
            <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={watch[key]} disabled={disabled} onChange={(e) => change({ [key]: e.target.checked })} />
            <span><b>{t(`daywatch:${key}`)}</b><br /><span className="text-muted-foreground">{t(`daywatch:${key}_hint${key === 'email' && disabled ? '_off' : ''}`)}</span></span>
        </label>
    );
    const minutes = (key: 'routine_minutes' | 'answer_minutes') => (
        <Input type="number" min={5} max={600} label={t(`daywatch:${key}`)} value={String(watch[key])} onChange={(e) => change({ [key]: Number(e.target.value) })} />
    );

    return (
        <Card>
            <CardContent className="space-y-5 p-6">
                <div className="flex items-start gap-4">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-input bg-primary-soft text-primary"><Sunrise className="h-5 w-5" /></span>
                    <div>
                        <h3 className="text-h3 text-foreground">{t('daywatch:title')}</h3>
                        <p className="text-caption text-muted-foreground">{t('daywatch:intro')}</p>
                    </div>
                </div>
                {check('routine_alerts')}
                {watch.routine_alerts && minutes('routine_minutes')}
                {check('checkin')}
                {watch.checkin && (
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Input type="time" label={t('daywatch:checkin_time')} value={watch.checkin_time} onChange={(e) => change({ checkin_time: e.target.value })} />
                        {minutes('answer_minutes')}
                    </div>
                )}
                {check('tablet_alerts')}
                {(watch.routine_alerts || watch.checkin || watch.tablet_alerts) && (
                    <>
                        <fieldset>
                            <legend className="mb-2 text-caption font-medium text-foreground">{t('daywatch:who')}</legend>
                            <div className="flex flex-wrap gap-x-5 gap-y-2">
                                {members.map((m) => (
                                    <label key={m.id} className="flex items-center gap-2 text-caption text-foreground">
                                        <input type="checkbox" className="h-5 w-5" checked={watch.member_ids.includes(m.id)}
                                            onChange={(e) => change({ member_ids: e.target.checked ? [...watch.member_ids, m.id] : watch.member_ids.filter((id) => id !== m.id) })} />
                                        {m.name}
                                    </label>
                                ))}
                            </div>
                            <p className="mt-1 text-micro text-muted-foreground">{t('daywatch:who_hint')}</p>
                        </fieldset>
                        {check('email', !canEmail)}
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Input type="date" label={t('daywatch:away_from')} value={watch.away_from ?? ''} onChange={(e) => change({ away_from: e.target.value || null })} />
                            <Input type="date" label={t('daywatch:away_to')} value={watch.away_to ?? ''} onChange={(e) => change({ away_to: e.target.value || null })} />
                        </div>
                    </>
                )}
                <p className="text-micro text-muted-foreground">{t('daywatch:limits')}</p>
                <div className="flex items-center gap-3">
                    <Button onClick={() => void save()} disabled={busy}>{t('common:actions.save')}</Button>
                    {message && <span role="status" className={message.ok ? 'text-caption text-primary' : 'text-caption text-destructive'}>{message.text}</span>}
                </div>
            </CardContent>
        </Card>
    );
};

export default DayWatchCard;
