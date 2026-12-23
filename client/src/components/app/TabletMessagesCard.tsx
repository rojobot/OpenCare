import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImagePlus, Send, TabletSmartphone, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { photoDataUrl } from '../../lib/photo';
import { formatDate } from '../../lib/utils';
import { formatClock } from '../../i18n/format';
import { useAuth } from '../../contexts/AuthContext';
import { useCircle } from '../../contexts/CircleContext';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';
import { Button, Card, CardContent, Textarea } from '../ui';

interface TabletMessage { id: string; author_user_id: string | null; author_name: string; content: string; has_photo: boolean; created_at: string; seen_at: string | null; reply: 'thanks' | 'love' | 'call' | null }
const PATH = '/api/tablet-messages';
const MAX_TEXT = 300;
const SHOWN = 4;

/** Messages page: a few words or a photo for the resident's own screen. */
const TabletMessagesCard: React.FC = () => {
    const { t } = useTranslation(['tablet', 'common']);
    const { user } = useAuth();
    const { activeCircle, canWriteContent, isAdmin } = useCircle();
    const [messages, setMessages] = useState<TabletMessage[]>([]);
    const [content, setContent] = useState('');
    const [photo, setPhoto] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const fileRef = useRef<HTMLInputElement>(null);
    const allowed = Boolean(activeCircle?.id) && canWriteContent;

    const load = useCallback(async () => {
        if (!allowed) return;
        try {
            const res = await api.get<{ success: boolean; data?: TabletMessage[] }>(PATH);
            setMessages(Array.isArray(res.data) ? res.data : []);
        } catch {
            setError(t('common:states.error'));
        }
    }, [allowed, t]);
    useEffect(() => { void load(); }, [load, activeCircle?.id]);
    useWebSocketUpdates('tablet_messages', () => void load());

    if (!allowed) return null;

    const act = async (action: () => Promise<unknown>) => {
        setBusy(true);
        setError('');
        try {
            await action();
            await load();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
        } finally {
            setBusy(false);
        }
    };
    const pick = (file: File | undefined) => {
        if (file) void act(async () => setPhoto(await photoDataUrl(file)));
        if (fileRef.current) fileRef.current.value = '';
    };
    const send = () => act(async () => {
        await api.post(PATH, { content: content.trim(), photo });
        setContent('');
        setPhoto(null);
    });
    const state = (m: TabletMessage): string => {
        if (m.reply) return t('tablet:replied', { reply: t(`tablet:replies.${m.reply}`) });
        return m.seen_at ? t('tablet:seen', { date: formatDate(m.seen_at), time: formatClock(m.seen_at) }) : t('tablet:waiting');
    };

    return (
        <Card>
            <CardContent className="space-y-4 p-5">
                <div className="flex items-start gap-3">
                    <TabletSmartphone className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                    <div>
                        <h2 className="text-h3 text-foreground">{t('tablet:title')}</h2>
                        <p className="text-caption text-muted-foreground">{t('tablet:intro')}</p>
                    </div>
                </div>
                <Textarea value={content} maxLength={MAX_TEXT} rows={2} onChange={(e) => setContent(e.target.value)} placeholder={t('tablet:placeholder')} aria-label={t('tablet:title')} />
                {photo && (
                    <div className="relative w-fit">
                        <img src={photo} alt="" className="max-h-40 rounded-input" />
                        <button type="button" onClick={() => setPhoto(null)} aria-label={t('tablet:removePhoto')} className="absolute right-1 top-1 rounded-full bg-card p-1 shadow"><X className="h-4 w-4" /></button>
                    </div>
                )}
                <div className="flex flex-wrap gap-2">
                    <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
                    <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={busy}><ImagePlus className="mr-2 h-4 w-4" />{t('tablet:addPhoto')}</Button>
                    <Button onClick={() => void send()} disabled={busy || (!content.trim() && !photo)}><Send className="mr-2 h-4 w-4" />{t('tablet:send')}</Button>
                </div>
                {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
                {messages.length > 0 && (
                    <ul className="divide-y divide-border border-t border-border">
                        {messages.slice(0, SHOWN).map((m) => (
                            <li key={m.id} className="flex items-center gap-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-body-sm text-foreground"><b>{m.author_name}</b> {m.has_photo && `[${t('tablet:photo')}]`} {m.content}</p>
                                    <p className="text-micro text-muted-foreground">{state(m)}</p>
                                </div>
                                {(isAdmin || m.author_user_id === user?.id) && (
                                    <Button variant="ghost" size="icon" aria-label={t('tablet:delete')} disabled={busy} onClick={() => void act(() => api.delete(`${PATH}/${m.id}`))}><Trash2 className="h-4 w-4" /></Button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
};

export default TabletMessagesCard;
