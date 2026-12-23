import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Mail, Plus, Printer, Stethoscope, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { formatClock } from '../i18n/format';
import { cn } from '../lib/utils';
import { useCircle } from '../contexts/CircleContext';
import { day, isOut, summaryBlocks, summaryText, type Section, type VisitSummary } from '../lib/visitSummary';
import { Badge, Button, Card, CardContent, Input, Select } from '../components/ui';
import { EmptyState } from '../components/app';

interface VisitLine { id: string; clinician: string; visit_at: string; status: 'draft' | 'approved'; shared_at: string | null }
interface ListData { visits: VisitLine[]; doctors: { id: string; name: string; email: string }[]; can_email: boolean }
type Answer = { success: boolean; data?: VisitSummary };

/** Only the summary prints: black on white, nothing of the app around it. */
const PRINT = `@media print { body * { visibility: hidden; } #visit-summary, #visit-summary * { visibility: visible; }
#visit-summary { position: absolute; inset: 0 0 auto; border: 0; box-shadow: none; color: #000; background: #fff; font-size: 11pt; } #visit-summary .no-print { display: none !important; } }`;

/** Prepare a visit: questions to bring, and what happened since the last one. */
const DoctorVisits: React.FC = () => {
    const { t } = useTranslation(['visits', 'medications', 'common']);
    const { activeCircle } = useCircle();
    const units = activeCircle?.settings?.unit_system === 'imperial' ? 'imperial' as const : 'metric' as const;
    const [params, setParams] = useSearchParams();
    const chosen = params.get('visit');
    const [list, setList] = useState<ListData | null>(null);
    const [data, setData] = useState<VisitSummary | null>(null);
    const [question, setQuestion] = useState('');
    const [consent, setConsent] = useState('');
    const [doctor, setDoctor] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const loadList = useCallback(async () => {
        const res = await api.get<{ success: boolean; data?: ListData }>('/api/doctor-visits');
        if (Array.isArray(res.data?.visits)) setList(res.data);
    }, []);
    useEffect(() => {
        loadList().catch((err: unknown) => setError(err instanceof Error ? err.message : t('common:states.error')));
    }, [loadList, activeCircle?.id, t]);
    useEffect(() => {
        setData(null);
        if (!chosen) return;
        let current = true;
        api.get<Answer>(`/api/doctor-visits/${chosen}`).then((res) => { if (current) setData(res.data ?? null); })
            .catch((err: unknown) => { if (current) setError(err instanceof Error ? err.message : t('common:states.error')); });
        return () => { current = false; };
    }, [chosen, t]);

    /** Every change answers with the whole summary, so the page never guesses. */
    const act = async (call: () => Promise<Answer>) => {
        setBusy(true);
        setError('');
        try {
            const res = await call();
            if (res.data) setData(res.data);
            await loadList();
            return true;
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
            return false;
        } finally {
            setBusy(false);
        }
    };
    const path = `/api/doctor-visits/${chosen}`;
    const toggle = (section: Section) => data && act(() => api.put(path, {
        hidden: data.visit.hidden.includes(section) ? data.visit.hidden.filter((s) => s !== section) : [...data.visit.hidden, section],
    }));
    const approved = data?.visit.status === 'approved';
    const problem = error && <p role="alert" className="rounded-input bg-destructive/10 p-3 text-caption text-destructive">{error}</p>;

    if (!chosen) {
        return (
            <div className="mx-auto max-w-3xl space-y-4">
                <div><h1 className="text-h1 text-foreground">{t('visits:title')}</h1><p className="text-caption text-muted-foreground">{t('visits:intro')}</p></div>
                {problem}
                {list?.visits.length === 0 && <EmptyState icon={<Stethoscope className="h-8 w-8" />} title={t('visits:empty')} description={t('visits:emptyHint')} />}
                {list?.visits.map((v) => (
                    <button key={v.id} type="button" onClick={() => setParams({ visit: v.id })} className="flex w-full items-center gap-4 rounded-card border border-border bg-card p-4 text-left hover:border-border-strong">
                        <Stethoscope className="h-5 w-5 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1"><b className="block truncate text-foreground">{v.clinician}</b><span className="text-caption text-muted-foreground">{day(v.visit_at)}, {formatClock(v.visit_at)}</span></span>
                        <Badge variant={v.status === 'approved' ? 'success' : 'secondary'}>{t(v.shared_at ? 'visits:shared' : `visits:${v.status}`)}</Badge>
                    </button>
                ))}
            </div>
        );
    }

    return (
        <div className="mx-auto max-w-3xl space-y-4">
            <style>{PRINT}</style>
            <Button variant="ghost" onClick={() => setParams({})}>{t('visits:back')}</Button>
            {problem}
            {data && (
                <>
                    <Card>
                        <CardContent className="space-y-3 p-5">
                            <h2 className="text-h3 text-foreground">{t('visits:questionsTitle')}</h2>
                            <ul className="space-y-2">
                                {data.items.map((item) => (
                                    <li key={item.id} className="flex items-center gap-3">
                                        <input type="checkbox" className="h-5 w-5 shrink-0" checked={item.done} disabled={busy} aria-label={item.text} onChange={(e) => void act(() => api.put(`${path}/items/${item.id}`, { done: e.target.checked }))} />
                                        <span className={cn('flex-1 text-body-sm', item.done && 'text-muted-foreground line-through')}>{item.text}</span>
                                        <Button variant="ghost" size="icon" aria-label={t('visits:remove')} disabled={busy} onClick={() => void act(() => api.delete(`${path}/items/${item.id}`))}><Trash2 className="h-4 w-4" /></Button>
                                    </li>
                                ))}
                            </ul>
                            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act(() => api.post(`${path}/items`, { text: question })).then((ok) => { if (ok) setQuestion(''); }); }}>
                                <div className="flex-1"><Input label={t('visits:addQuestion')} value={question} maxLength={500} onChange={(e) => setQuestion(e.target.value)} /></div>
                                <Button type="submit" disabled={busy || !question.trim()}><Plus className="h-4 w-4" aria-hidden="true" /><span className="sr-only">{t('visits:addQuestion')}</span></Button>
                            </form>
                            <p className="text-micro text-muted-foreground">{t('visits:carryOver')}</p>
                        </CardContent>
                    </Card>

                    <Card id="visit-summary">
                        <CardContent className="space-y-4 p-6">
                            <header>
                                <h1 className="text-h2">{data.recipient?.name}</h1>
                                {data.recipient?.birth_date && <p>{t('visits:born', { date: day(data.recipient.birth_date) })}</p>}
                                <p>{t('visits:period', { since: day(data.period.since), until: day(data.period.until), clinician: data.visit.clinician })}</p>
                                <label className="no-print mt-2 flex items-center gap-2 text-caption">{t('visits:since')}
                                    <input type="date" className="rounded-input border border-border bg-card px-2 py-1" value={data.visit.since} max={data.visit.visit_at.slice(0, 10)} disabled={busy}
                                        onChange={(e) => { if (e.target.value) void act(() => api.put(path, { since: e.target.value })); }} />
                                </label>
                                <p className="mt-2 text-caption italic">{t('visits:warning')} {t('visits:gaps', { days: data.days_with_ticks, total: data.period.days })}</p>
                            </header>
                            <section><h2 className="font-semibold">{t('visits:allergies')}</h2><p><b>{data.allergies.length ? data.allergies.join(', ') : t('visits:noAllergies')}</b></p></section>
                            {summaryBlocks(t, data, units).map((block) => {
                                const hidden = isOut(data, block.section);
                                const held = data.visit.held_back.includes(block.section);
                                return (
                                    <section key={block.section} className={cn(hidden && 'no-print opacity-50')}>
                                        <div className="flex items-center justify-between gap-3 border-b border-border pb-1">
                                            <h2 className="font-semibold">{block.title}</h2>
                                            <label className="no-print flex items-center gap-2 text-caption"><input type="checkbox" className="h-4 w-4" checked={!hidden} disabled={busy || held} onChange={() => void toggle(block.section)} />{held ? t('visits:heldBack', { name: data.recipient?.name.split(' ')[0] ?? '' }) : t('visits:include')}</label>
                                        </div>
                                        {!hidden && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-body-sm">{block.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
                                    </section>
                                );
                            })}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardContent className="space-y-4 p-5">
                            {data.consent ? <p className="text-caption text-muted-foreground">{t('visits:consentGiven', { name: data.consent.by, date: day(data.consent.at) })}</p> : (
                                <div className="flex items-end gap-2">
                                    <div className="flex-1"><Input label={t('visits:consentAsk')} value={consent} maxLength={100} onChange={(e) => setConsent(e.target.value)} placeholder={data.recipient?.name} /></div>
                                    <Button variant="secondary" disabled={busy || !consent.trim()} onClick={() => void act(() => api.post(`${path}/consent`, { by: consent }))}>{t('visits:consentSave')}</Button>
                                </div>
                            )}
                            {approved ? (
                                <>
                                    <p className="flex items-center gap-2 text-body-sm text-foreground"><CheckCircle2 className="h-5 w-5 text-primary" />{t('visits:approvedHint')}</p>
                                    <Button onClick={() => window.print()}><Printer className="mr-2 h-4 w-4" />{t('visits:print')}</Button>
                                    {list?.can_email && list.doctors.length > 0 && (
                                        <div className="flex items-end gap-2">
                                            <div className="flex-1"><Select value={doctor} onValueChange={setDoctor} placeholder={t('visits:choose')} options={list.doctors.map((d) => ({ value: d.id, label: `${d.name} (${d.email})` }))} /></div>
                                            <Button variant="secondary" disabled={busy || !doctor} onClick={() => { if (window.confirm(t('visits:emailConfirm'))) void act(() => api.post(`${path}/email`, { contact_id: doctor, subject: t('visits:subject', { name: data.recipient?.name ?? '' }), text: summaryText(t, data, units) })); }}>
                                                <Mail className="mr-2 h-4 w-4" />{t('visits:email')}
                                            </Button>
                                        </div>
                                    )}
                                    {data.visit.shared_at && <p className="text-caption text-muted-foreground">{t('visits:sharedOn', { date: day(data.visit.shared_at) })}</p>}
                                </>
                            ) : (
                                <><p className="text-caption text-muted-foreground">{t('visits:approveHint')}</p><Button disabled={busy || !data.consent} onClick={() => void act(() => api.post(`${path}/approve`, {}))}>{t('visits:approve')}</Button></>
                            )}
                        </CardContent>
                    </Card>
                </>
            )}
        </div>
    );
};

export default DoctorVisits;
