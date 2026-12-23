import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PackagePlus } from 'lucide-react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/utils';
import { Button, Input } from '../ui';

export interface RefillFields { refills_left: number | null; prescription_ends: string | null; pharmacy: string | null; last_filled: string | null }

const DAY_MS = 86_400_000;
const ENDING_DAYS = 30;
const SOON_DAYS = 7;
/** Same order as the server (lib/refills): the first that applies. */
export function refillState(med: RefillFields, daysLeft: number | null, low: boolean, today: Date = new Date()): 'no_refills' | 'ending' | 'refill_soon' | null {
    if (med.refills_left === 0) return 'no_refills';
    if (med.prescription_ends && (new Date(`${med.prescription_ends.slice(0, 10)}T12:00:00`).getTime() - today.getTime()) / DAY_MS <= ENDING_DAYS) return 'ending';
    return low || (daysLeft !== null && daysLeft <= SOON_DAYS) ? 'refill_soon' : null;
}

/** Below the stock: a pickup in two taps, and what the prescription still allows. */
const RefillPanel: React.FC<{ med: RefillFields & { id: string }; onSaved: () => Promise<void> }> = ({ med, onSaved }) => {
    const { t } = useTranslation(['refill', 'common']);
    const [picked, setPicked] = useState('');
    const [left, setLeft] = useState(med.refills_left === null ? '' : String(med.refills_left));
    const [ends, setEnds] = useState(med.prescription_ends?.slice(0, 10) ?? '');
    const [pharmacy, setPharmacy] = useState(med.pharmacy ?? '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const act = async (action: () => Promise<unknown>) => {
        setBusy(true);
        setError('');
        try {
            await action();
            await onSaved();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="mt-6 space-y-4 border-t border-border pt-5">
            <div className="flex items-end gap-3">
                <Input type="number" min={1} inputMode="decimal" label={t('refill:picked')} value={picked} onChange={(e) => setPicked(e.target.value)} />
                <Button disabled={busy || !(Number(picked) > 0)} onClick={() => void act(() => api.post(`/api/medications/${med.id}/refill`, { quantity: Number(picked) }))}>
                    <PackagePlus className="mr-2 h-4 w-4" />{t('refill:pickedUp')}
                </Button>
            </div>
            <p className="text-micro text-muted-foreground">{t('refill:pickedHint')}{med.last_filled ? ` ${t('refill:lastFilled', { date: formatDate(med.last_filled) })}` : ''}</p>
            <div className="grid gap-4 sm:grid-cols-3">
                <Input type="number" min={0} max={99} label={t('refill:left')} value={left} onChange={(e) => setLeft(e.target.value)} />
                <Input type="date" label={t('refill:ends')} value={ends} onChange={(e) => setEnds(e.target.value)} />
                <Input label={t('refill:pharmacy')} value={pharmacy} maxLength={100} onChange={(e) => setPharmacy(e.target.value)} />
            </div>
            {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
            <Button variant="secondary" disabled={busy} onClick={() => void act(() => api.put(`/api/medications/${med.id}/refill-info`, {
                refills_left: left === '' ? null : Number(left), prescription_ends: ends || null, pharmacy: pharmacy || null,
            }))}>{t('refill:save')}</Button>
        </div>
    );
};

export default RefillPanel;
