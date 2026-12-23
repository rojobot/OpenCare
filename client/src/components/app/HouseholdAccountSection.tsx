import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, MinusCircle, Unplug } from 'lucide-react';
import { api } from '../../lib/api';
import { beginOAuth, PROVIDER_NAMES, takeOAuthReturn, type OAuthProvider } from '../../lib/oauth';
import { useCircle } from '../../contexts/CircleContext';
import { Button, Card, CardContent, Input } from '../ui';
import ProviderButton, { ProviderMark } from './ProviderButton';

interface HouseholdAccount { provider: OAuthProvider; email: string; features: string[]; connected_at: string }
interface HouseholdState { account: HouseholdAccount | null; providers: OAuthProvider[]; features: string[] }

const PATH = '/api/household-account';

/**
 * Integrations page, admins only: the one account whose calendar, tasks,
 * contacts and e-mail the app uses. Everything is granted in one approval.
 */
const HouseholdAccountSection: React.FC = () => {
    const { t } = useTranslation(['account', 'common']);
    const { activeCircle, isAdmin } = useCircle();
    const [state, setState] = useState<HouseholdState | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [appleOpen, setAppleOpen] = useState(false);
    const [email, setEmail] = useState('');
    const [appPassword, setAppPassword] = useState('');
    const allowed = Boolean(activeCircle?.id) && isAdmin;

    const load = useCallback(async () => {
        const res = await api.get<{ success: boolean; data?: Partial<HouseholdState> }>(PATH);
        const data = res.data;
        if (Array.isArray(data?.providers) && Array.isArray(data?.features)) {
            setState({ account: data.account ?? null, providers: data.providers, features: data.features });
        }
    }, []);

    /** Runs one action, shows its error, then reads the state again. */
    const act = useCallback(async (action: () => Promise<unknown>) => {
        setBusy(true);
        setError(null);
        try {
            await action();
            await load();
            return true;
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
            return false;
        } finally {
            setBusy(false);
        }
    }, [load, t]);

    useEffect(() => {
        if (!allowed) return;
        const answer = takeOAuthReturn('household');
        void (async () => {
            if (answer && 'code' in answer) await act(() => api.post(`${PATH}/complete`, answer));
            if (answer && 'error' in answer) setError(t(`account:errors.${answer.error}`));
            await load().catch(() => setState(null));
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allowed, activeCircle?.id]);

    if (!allowed || !state) return null;
    const { account } = state;

    const connectApple = async (event: React.FormEvent) => {
        event.preventDefault();
        const done = await act(() => api.post(`${PATH}/apple`, { email, app_password: appPassword }));
        setAppPassword('');
        if (done) setAppleOpen(false);
    };

    const disconnect = () => {
        if (window.confirm(t('account:household.confirmDisconnect'))) void act(() => api.delete(PATH));
    };

    return (
        <section>
            <h2 className="mb-1 font-serif text-h2">{t('account:household.title')}</h2>
            <p className="mb-4 text-caption text-muted-foreground">{t('account:household.intro')}</p>
            <Card>
                <CardContent className="space-y-5 p-6">
                    {account && (
                        <div className="flex flex-wrap items-center gap-3">
                            <ProviderMark provider={account.provider} size={24} />
                            <div className="min-w-0 flex-1">
                                <p className="text-body font-semibold text-foreground">{PROVIDER_NAMES[account.provider]}</p>
                                <p className="break-all text-caption text-muted-foreground">{account.email}</p>
                            </div>
                            <Button variant="secondary" onClick={disconnect} disabled={busy}>
                                <Unplug className="mr-2 h-4 w-4" />
                                {t('account:household.disconnect')}
                            </Button>
                        </div>
                    )}

                    <ul className="grid gap-2 sm:grid-cols-2">
                        {state.features.map((feature) => {
                            const on = account?.features.includes(feature) ?? false;
                            return (
                                <li key={feature} className="flex items-center gap-2 text-body-sm text-foreground">
                                    {account && (on
                                        ? <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                                        : <MinusCircle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />)}
                                    {t(`account:features.${feature}`)}
                                    {account && !on && <span className="text-micro text-muted-foreground">{t('account:household.notOffered')}</span>}
                                </li>
                            );
                        })}
                    </ul>

                    {!account && (
                        <div className="space-y-3">
                            {state.providers.map((provider) => (
                                <ProviderButton
                                    key={provider}
                                    provider={provider}
                                    label={t('account:household.connect', { provider: PROVIDER_NAMES[provider] })}
                                    disabled={busy}
                                    onClick={() => (provider === 'apple'
                                        ? setAppleOpen((open) => !open)
                                        : void act(() => beginOAuth('household', provider)))}
                                />
                            ))}
                        </div>
                    )}

                    {!account && appleOpen && (
                        <form onSubmit={(event) => void connectApple(event)} className="space-y-4 rounded-input bg-surface-2 p-4">
                            <p className="text-caption text-foreground">{t('account:apple.explain')}</p>
                            <p className="text-caption text-foreground">{t('account:apple.how')}</p>
                            <Input label={t('account:apple.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                            <Input
                                label={t('account:apple.password')}
                                type="password"
                                autoComplete="off"
                                value={appPassword}
                                onChange={(e) => setAppPassword(e.target.value)}
                                placeholder="xxxx-xxxx-xxxx-xxxx"
                                required
                            />
                            <Button type="submit" disabled={busy}>{t('account:household.connect', { provider: 'iCloud' })}</Button>
                        </form>
                    )}

                    {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
                </CardContent>
            </Card>
        </section>
    );
};

export default HouseholdAccountSection;
