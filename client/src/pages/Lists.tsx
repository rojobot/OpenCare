import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { day } from '../lib/visitSummary';
import { useCircle } from '../contexts/CircleContext';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { Badge, Button, Card, CardContent, Dialog, Input, Textarea } from '../components/ui';
import { EmptyState } from '../components/app';

interface Item { text: string; detail: string; date: string | null }
interface InfoList { id: string; title: string; on_tablet: boolean; items: Item[]; version: number; updated_by_name: string | null; updated_at: string }
interface Draft { id: string | null; version: number; title: string; on_tablet: boolean; items: (Item & { key: number })[] }

const PATH = '/api/lists';
const MAX_ITEMS = 60;
let nextKey = 0;
const row = (item: Item) => ({ ...item, key: nextKey++ });
const EMPTY: Item = { text: '', detail: '', date: null };

/** Lists the family write and the resident reads on the tablet: "Bin days", "How to use the oven". */
const Lists: React.FC = () => {
    const { t } = useTranslation(['lists', 'common']);
    const { activeCircle, canWriteContent } = useCircle();
    const [lists, setLists] = useState<InfoList[] | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [error, setError] = useState('');
    const [formError, setFormError] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await api.get<{ data?: InfoList[] }>(PATH);
            setLists(Array.isArray(res.data) ? res.data : []);
            setError('');
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
        }
    }, [t]);
    useEffect(() => { void load(); }, [load, activeCircle?.id]);
    useWebSocketUpdates('info_lists', () => void load());

    const open = (list: InfoList | null) => {
        setFormError('');
        setDraft(list
            ? { id: list.id, version: list.version, title: list.title, on_tablet: list.on_tablet, items: list.items.map(row) }
            : { id: null, version: 0, title: '', on_tablet: true, items: [row(EMPTY)] });
    };
    const change = (key: number, patch: Partial<Item>) => setDraft((d) => d && { ...d, items: d.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) });
    const move = (at: number, by: -1 | 1) => setDraft((d) => {
        if (!d) return d;
        const items = [...d.items];
        [items[at], items[at + by]] = [items[at + by], items[at]];
        return { ...d, items };
    });

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!draft) return;
        if (draft.items.some((i) => !i.text.trim() && (i.detail.trim() || i.date))) { setFormError(t('lists:needsText')); return; }
        setBusy(true);
        setFormError('');
        const body = { title: draft.title.trim(), on_tablet: draft.on_tablet, version: draft.version, items: draft.items.map(({ text, detail, date }) => ({ text, detail, date })) };
        try {
            await (draft.id ? api.put(`${PATH}/${draft.id}`, body) : api.post(PATH, body));
            setDraft(null);
            await load();
        } catch (err: unknown) {
            setFormError(err instanceof Error ? err.message : t('common:states.error'));
        } finally {
            setBusy(false);
        }
    };
    const remove = async (list: InfoList) => {
        if (!window.confirm(t('lists:confirmDelete', { title: list.title }))) return;
        try {
            await api.delete(`${PATH}/${list.id}`);
            await load();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
        }
    };

    return (
        <div className="mx-auto max-w-3xl space-y-6">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                <div><h1 className="text-h1 text-foreground">{t('lists:title')}</h1><p className="text-body text-muted-foreground">{t('lists:intro')}</p></div>
                {canWriteContent && <Button className="shrink-0" onClick={() => open(null)}><Plus className="mr-2 h-4 w-4" />{t('lists:new')}</Button>}
            </div>
            {error && <p role="alert" className="rounded-input bg-destructive/10 p-3 text-caption text-destructive">{error}</p>}
            {lists?.length === 0 && <EmptyState icon={<ListChecks className="h-10 w-10" />} title={t('lists:empty')} />}
            {lists?.map((list) => {
                const shown = list.on_tablet && list.items.length > 0;
                return (
                    <Card key={list.id} hover={false}>
                        <CardContent className="space-y-3 p-5">
                            <div className="flex items-start justify-between gap-3">
                                <div>
                                    <h2 className="text-h3 text-foreground">{list.title}</h2>
                                    <p className="text-micro text-muted-foreground">{t('lists:changed', { name: list.updated_by_name ?? '', date: day(list.updated_at) })}</p>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                    <Badge variant={shown ? 'primary' : 'secondary'}>{t(shown ? 'lists:onTablet' : 'lists:notOnTablet')}</Badge>
                                    {canWriteContent && (
                                        <>
                                            <Button variant="ghost" size="icon" aria-label={`${t('common:actions.edit')}: ${list.title}`} onClick={() => open(list)}><Pencil className="h-4 w-4" /></Button>
                                            <Button variant="ghost" size="icon" aria-label={`${t('common:actions.delete')}: ${list.title}`} onClick={() => void remove(list)}><Trash2 className="h-4 w-4 text-danger" /></Button>
                                        </>
                                    )}
                                </div>
                            </div>
                            <ul className="space-y-1.5 text-body-sm text-foreground">
                                {list.items.map((item, i) => (
                                    <li key={i}><b>{item.text}</b>{item.date && ` (${day(`${item.date}T12:00:00`)})`}{item.detail && <span className="block text-muted-foreground">{item.detail}</span>}</li>
                                ))}
                            </ul>
                        </CardContent>
                    </Card>
                );
            })}

            <Dialog open={draft !== null} onOpenChange={(isOpen) => { if (!isOpen) setDraft(null); }} title={t(draft?.id ? 'lists:edit' : 'lists:new')}>
                {draft && (
                    <form onSubmit={(e) => void save(e)} className="space-y-4">
                        <Input label={t('lists:name')} value={draft.title} maxLength={60} required placeholder={t('lists:namePlaceholder')} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                        <label className="flex items-center gap-3 text-caption text-foreground">
                            <input type="checkbox" className="h-5 w-5" checked={draft.on_tablet} onChange={(e) => setDraft({ ...draft, on_tablet: e.target.checked })} />{t('lists:show')}
                        </label>
                        {draft.items.map((item, i) => (
                            <fieldset key={item.key} className="space-y-2 rounded-input border border-border p-3">
                                <legend className="px-1 text-micro text-muted-foreground">{t('lists:line', { number: i + 1 })}</legend>
                                <Input label={t('lists:text')} value={item.text} maxLength={200} onChange={(e) => change(item.key, { text: e.target.value })} />
                                <Textarea label={t('lists:detail')} rows={2} value={item.detail} maxLength={300} onChange={(e) => change(item.key, { detail: e.target.value })} />
                                <div className="flex items-end gap-1">
                                    <div className="flex-1"><Input type="date" label={t('lists:date')} value={item.date ?? ''} onChange={(e) => change(item.key, { date: e.target.value || null })} /></div>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('lists:up')} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></Button>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('lists:down')} disabled={i === draft.items.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></Button>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('lists:removeLine')} onClick={() => setDraft({ ...draft, items: draft.items.filter((x) => x.key !== item.key) })}><Trash2 className="h-4 w-4 text-danger" /></Button>
                                </div>
                            </fieldset>
                        ))}
                        {draft.items.length < MAX_ITEMS && <Button type="button" variant="secondary" onClick={() => setDraft({ ...draft, items: [...draft.items, row(EMPTY)] })}><Plus className="mr-2 h-4 w-4" />{t('lists:addLine')}</Button>}
                        {formError && <p role="alert" className="rounded-input bg-destructive/10 p-3 text-caption text-destructive">{formError}</p>}
                        <div className="flex justify-end gap-3 pt-2">
                            <Button type="button" variant="secondary" onClick={() => setDraft(null)}>{t('common:actions.cancel')}</Button>
                            <Button type="submit" disabled={busy || !draft.title.trim()}>{t('common:actions.save')}</Button>
                        </div>
                    </form>
                )}
            </Dialog>
        </div>
    );
};

export default Lists;
