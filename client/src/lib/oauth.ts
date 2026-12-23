import { api } from './api';

export type OAuthProvider = 'google' | 'apple' | 'microsoft';
export type OAuthPurpose = 'signin' | 'link' | 'household';

/** Proper names: the same in every language. */
export const PROVIDER_NAMES: Record<OAuthProvider, string> = { google: 'Google', apple: 'Apple', microsoft: 'Microsoft' };

const STORAGE_KEY = 'opencare-oauth';
const START_PATHS: Record<OAuthPurpose, string> = {
    signin: '/api/auth/oauth/start',
    link: '/api/auth/oauth/links/start',
    household: '/api/household-account/start',
};

/**
 * Leaves for the provider's page. The secret stays in this tab: the answer that
 * comes back in the address is worthless without it.
 */
export async function beginOAuth(purpose: OAuthPurpose, provider: OAuthProvider, inviteToken?: string | null): Promise<void> {
    const res = await api.post<{ success: boolean; data: { url: string; secret: string } }>(
        START_PATHS[purpose],
        { provider, ...(inviteToken ? { inviteToken } : {}) }
    );
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ purpose, secret: res.data.secret }));
    window.location.assign(res.data.url);
}

export type OAuthReturn = { code: string; secret: string } | { error: string } | null;

const ERROR_KEYS = ['cancelled', 'expired', 'provider', 'no_email'];

/** Reads the provider's answer once, and takes it out of the address and the history. */
export function takeOAuthReturn(purpose: OAuthPurpose): OAuthReturn {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('oauth');
    const error = url.searchParams.get('oauth_error');
    if (!code && !error) return null;

    let stored: { purpose?: string; secret?: string } = {};
    try {
        stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as typeof stored;
    } catch {
        // Unreadable: handled below as an expired attempt.
    }
    // Another page's answer: leave it alone.
    if (stored.purpose && stored.purpose !== purpose) return null;

    sessionStorage.removeItem(STORAGE_KEY);
    url.searchParams.delete('oauth');
    url.searchParams.delete('oauth_error');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);

    if (error) return { error: ERROR_KEYS.includes(error) ? error : 'provider' };
    return code && stored.secret ? { code, secret: stored.secret } : { error: 'expired' };
}
