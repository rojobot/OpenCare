import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, KeyRound } from 'lucide-react';
import { api } from '../../lib/api';
import { beginOAuth, PROVIDER_NAMES, takeOAuthReturn, type OAuthProvider } from '../../lib/oauth';
import { Card, CardContent } from '../ui';
import ProviderButton, { ProviderMark } from './ProviderButton';

interface Links { linked: OAuthProvider[]; providers: OAuthProvider[] }

/** Settings: ties Google, Apple or Microsoft to the account the person is signed in to. */
const SignInMethodsCard: React.FC = () => {
    const { t } = useTranslation(['account', 'common']);
    const [links, setLinks] = useState<Links | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        const res = await api.get<{ success: boolean; data?: Partial<Links> }>('/api/auth/oauth/links');
        if (Array.isArray(res.data?.linked) && Array.isArray(res.data?.providers)) {
            setLinks({ linked: res.data.linked, providers: res.data.providers });
        }
    }, []);

    useEffect(() => {
        const answer = takeOAuthReturn('link');
        const run = async () => {
            if (answer && 'error' in answer) setError(t(`account:errors.${answer.error}`));
            if (answer && 'code' in answer) await api.post('/api/auth/oauth/links/complete', answer);
        };
        run()
            .catch((err: unknown) => setError(err instanceof Error ? err.message : t('common:states.error')))
            .then(load)
            .catch(() => setLinks(null));
        // Once, on arrival: the answer in the address can only be read one time.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const link = async (provider: OAuthProvider) => {
        setBusy(true);
        setError(null);
        try {
            await beginOAuth('link', provider);
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t('common:states.error'));
            setBusy(false);
        }
    };

    if (!links || (links.providers.length === 0 && links.linked.length === 0)) return null;
    const available = links.providers.filter((provider) => !links.linked.includes(provider));

    return (
        <Card>
            <CardContent className="p-6">
                <div className="flex items-start gap-4">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-input bg-primary-soft text-primary">
                        <KeyRound className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-4">
                        <div>
                            <h3 className="text-h3 text-foreground">{t('account:signIn.title')}</h3>
                            <p className="text-caption text-muted-foreground">{t('account:signIn.intro')}</p>
                        </div>
                        {links.linked.map((provider) => (
                            <p key={provider} className="flex items-center gap-3 text-body-sm text-foreground">
                                <ProviderMark provider={provider} />
                                {t('account:signIn.linked', { provider: PROVIDER_NAMES[provider] })}
                                <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden="true" />
                            </p>
                        ))}
                        {available.map((provider) => (
                            <ProviderButton
                                key={provider}
                                provider={provider}
                                label={t('account:signIn.add', { provider: PROVIDER_NAMES[provider] })}
                                onClick={() => void link(provider)}
                                disabled={busy}
                            />
                        ))}
                        {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
};

export default SignInMethodsCard;
