/**
 * Google, Apple and Microsoft: who can sign in, and what a household account
 * gives access to.
 *
 * Two separate approvals, on purpose:
 *  - signing in proves who a person is, and asks for nothing else;
 *  - the household account, connected once by a circle admin, covers every
 *    feature that needs an outside account, in one approval.
 * A caregiver who signs in therefore never hands over their own mailbox.
 */

import jwt from 'jsonwebtoken';

export const OAUTH_PROVIDERS = ['google', 'apple', 'microsoft'] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];
export const isOAuthProvider = (value: unknown): value is OAuthProvider =>
    typeof value === 'string' && (OAUTH_PROVIDERS as readonly string[]).includes(value);

/** What the app does with a household account. */
export const ACCOUNT_FEATURES = ['calendar', 'tasks', 'contacts', 'mail_read', 'mail_send'] as const;
export type AccountFeature = (typeof ACCOUNT_FEATURES)[number];

export interface ProviderConfig {
    id: OAuthProvider;
    clientId: string;
    authorizeUrl: string;
    tokenUrl: string;
    jwksUrl: string;
    /** Accepts the "iss" claim. Microsoft puts the person's tenant in it. */
    issuerOk: (issuer: string, claims: Record<string, unknown>) => boolean;
    signInScopes: string[];
    /** Apple only answers with a form POST when a name or an e-mail is asked. */
    formPost: boolean;
    pkce: boolean;
    clientSecret: () => string;
    /** The scope behind each feature; empty when the provider has no such access. */
    featureScopes: Partial<Record<AccountFeature, string>>;
    /** Extra scopes that keep the connection alive. */
    offlineScopes: string[];
    offlineParams: Record<string, string>;
}

const GOOGLE = 'https://www.googleapis.com/auth/';
const GRAPH = 'https://graph.microsoft.com/';
const TENANT_RE = /^[A-Za-z0-9.-]+$/;

const read = (env: NodeJS.ProcessEnv, key: string): string => env[key]?.trim() ?? '';

/** The provider's settings, or null when the server has none for it. */
export function providerConfig(id: OAuthProvider, env: NodeJS.ProcessEnv = process.env): ProviderConfig | null {
    if (id === 'google') {
        const clientId = read(env, 'GOOGLE_CLIENT_ID');
        const secret = read(env, 'GOOGLE_CLIENT_SECRET');
        if (!clientId || !secret) return null;
        return {
            id,
            clientId,
            authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
            tokenUrl: 'https://oauth2.googleapis.com/token',
            jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
            issuerOk: (iss) => iss === 'https://accounts.google.com' || iss === 'accounts.google.com',
            signInScopes: ['openid', 'email', 'profile'],
            formPost: false,
            pkce: true,
            clientSecret: () => secret,
            featureScopes: {
                calendar: `${GOOGLE}calendar`,
                tasks: `${GOOGLE}tasks`,
                contacts: `${GOOGLE}contacts.readonly`,
                mail_read: `${GOOGLE}gmail.readonly`,
                mail_send: `${GOOGLE}gmail.send`,
            },
            offlineScopes: [],
            offlineParams: { access_type: 'offline', prompt: 'consent' },
        };
    }
    if (id === 'microsoft') {
        const clientId = read(env, 'MICROSOFT_CLIENT_ID');
        const secret = read(env, 'MICROSOFT_CLIENT_SECRET');
        const tenant = read(env, 'MICROSOFT_TENANT') || 'common';
        if (!clientId || !secret || !TENANT_RE.test(tenant)) return null;
        const base = `https://login.microsoftonline.com/${tenant}`;
        return {
            id,
            clientId,
            authorizeUrl: `${base}/oauth2/v2.0/authorize`,
            tokenUrl: `${base}/oauth2/v2.0/token`,
            jwksUrl: `${base}/discovery/v2.0/keys`,
            issuerOk: (iss, claims) => typeof claims.tid === 'string' && TENANT_RE.test(claims.tid)
                && iss === `https://login.microsoftonline.com/${claims.tid}/v2.0`,
            signInScopes: ['openid', 'email', 'profile'],
            formPost: false,
            pkce: true,
            clientSecret: () => secret,
            featureScopes: {
                calendar: `${GRAPH}Calendars.ReadWrite`,
                tasks: `${GRAPH}Tasks.ReadWrite`,
                contacts: `${GRAPH}Contacts.Read`,
                mail_read: `${GRAPH}Mail.Read`,
                mail_send: `${GRAPH}Mail.Send`,
            },
            offlineScopes: ['offline_access'],
            offlineParams: { prompt: 'consent' },
        };
    }
    const clientId = read(env, 'APPLE_CLIENT_ID');
    const teamId = read(env, 'APPLE_TEAM_ID');
    const keyId = read(env, 'APPLE_KEY_ID');
    const privateKey = read(env, 'APPLE_PRIVATE_KEY').replace(/\\n/g, '\n');
    if (!clientId || !teamId || !keyId || !privateKey) return null;
    return {
        id,
        clientId,
        authorizeUrl: 'https://appleid.apple.com/auth/authorize',
        tokenUrl: 'https://appleid.apple.com/auth/token',
        jwksUrl: 'https://appleid.apple.com/auth/keys',
        issuerOk: (iss) => iss === 'https://appleid.apple.com',
        signInScopes: ['name', 'email'],
        formPost: true,
        pkce: false,
        // Apple has no fixed secret: it is a short-lived token signed with the key.
        clientSecret: () => jwt.sign({}, privateKey, {
            algorithm: 'ES256', keyid: keyId, issuer: teamId, subject: clientId,
            audience: 'https://appleid.apple.com', expiresIn: '5m',
        }),
        // Signing in with Apple never opens iCloud data. See lib/oauth/icloud.
        featureScopes: {},
        offlineScopes: [],
        offlineParams: {},
    };
}

export const enabledProviders = (env: NodeJS.ProcessEnv = process.env): OAuthProvider[] =>
    OAUTH_PROVIDERS.filter((id) => providerConfig(id, env) !== null);

/**
 * PASSWORD_LOGIN=false leaves only the providers. It is ignored while none is
 * configured, so that a typing mistake cannot lock everybody out.
 */
export const passwordLoginEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
    read(env, 'PASSWORD_LOGIN').toLowerCase() !== 'false' || enabledProviders(env).length === 0;

/** Every scope the household account needs, asked for in one approval. */
export const householdScopes = (config: ProviderConfig): string[] =>
    ['openid', 'email', ...config.offlineScopes, ...Object.values(config.featureScopes)];

/**
 * The features the person did not approve. Google lets people untick single
 * permissions, and Microsoft answers with or without the resource prefix.
 */
export function missingFeatures(config: ProviderConfig, granted: string): AccountFeature[] {
    const short = (scope: string): string => scope.toLowerCase().replace(GRAPH, '');
    const have = new Set(granted.split(/\s+/).filter(Boolean).map(short));
    return ACCOUNT_FEATURES.filter((feature) => {
        const scope = config.featureScopes[feature];
        return !scope || !have.has(short(scope));
    });
}
