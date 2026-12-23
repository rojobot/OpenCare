import { describe, it, expect, vi } from 'vitest';
import { generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';
import {
    ACCOUNT_FEATURES, enabledProviders, householdScopes, missingFeatures, passwordLoginEnabled, providerConfig, type ProviderConfig,
} from '../../server/src/lib/oauth/providers';
import { authorizeUrl, exchangeCode, verifyIdToken } from '../../server/src/lib/oauth/flow';
import { checkICloud, cleanAppPassword } from '../../server/src/lib/oauth/icloud';

// No real provider is ever called: keys, tokens and answers are made here.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = {
    GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret',
    MICROSOFT_CLIENT_ID: 'm-id', MICROSOFT_CLIENT_SECRET: 'm-secret',
    APPLE_CLIENT_ID: 'a-id', APPLE_TEAM_ID: 'team', APPLE_KEY_ID: 'key',
    APPLE_PRIVATE_KEY: apple.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().replace(/\n/g, '\\n'),
} as NodeJS.ProcessEnv;
const google = providerConfig('google', env) as ProviderConfig;
const microsoft = providerConfig('microsoft', env) as ProviderConfig;
const appleConfig = providerConfig('apple', env) as ProviderConfig;

const keys = async () => new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] }));
const sign = (claims: object, key = privateKey, options: jwt.SignOptions = {}) =>
    jwt.sign({ iss: 'https://accounts.google.com', aud: 'g-id', sub: '42', email: 'anna@example.com', email_verified: true, name: 'Anna', nonce: 'n', ...claims },
        key, { algorithm: 'RS256', keyid: 'k1', expiresIn: '5m', ...options });

describe('provider settings', () => {
    it('offers only the providers that are fully set up', () => {
        expect(enabledProviders({})).toEqual([]);
        expect(enabledProviders({ GOOGLE_CLIENT_ID: 'x' })).toEqual([]);
        expect(enabledProviders(env)).toEqual(['google', 'apple', 'microsoft']);
    });

    it('never turns passwords off while no provider works', () => {
        expect(passwordLoginEnabled({ PASSWORD_LOGIN: 'false' })).toBe(true);
        expect(passwordLoginEnabled({ ...env, PASSWORD_LOGIN: 'false' })).toBe(false);
        expect(passwordLoginEnabled(env)).toBe(true);
    });

    it('asks for identity only at sign-in, and for every feature on the household account', () => {
        expect(google.signInScopes).toEqual(['openid', 'email', 'profile']);
        for (const config of [google, microsoft]) {
            for (const feature of ACCOUNT_FEATURES) expect(householdScopes(config)).toContain(config.featureScopes[feature]);
        }
        expect(householdScopes(microsoft)).toContain('offline_access');
        expect(appleConfig.featureScopes).toEqual({});
    });

    it('spots a permission the person left unticked', () => {
        expect(missingFeatures(google, householdScopes(google).join(' '))).toEqual([]);
        expect(missingFeatures(google, householdScopes(google).filter((s) => !s.endsWith('gmail.send')).join(' '))).toEqual(['mail_send']);
        expect(missingFeatures(microsoft, 'Calendars.ReadWrite Tasks.ReadWrite Contacts.Read Mail.Read Mail.Send')).toEqual([]);
        expect(missingFeatures(google, '')).toEqual([...ACCOUNT_FEATURES]);
    });

    it('signs Apple\'s short-lived client secret', () => {
        const claims = jwt.verify(appleConfig.clientSecret(), apple.publicKey, { algorithms: ['ES256'] }) as jwt.JwtPayload;
        expect(claims).toMatchObject({ iss: 'team', sub: 'a-id', aud: 'https://appleid.apple.com' });
    });
});

describe('authorizeUrl', () => {
    const options = { redirectUri: 'https://care.example/cb', state: 's', nonce: 'n', verifier: 'v', scopes: ['openid'], offline: false };
    it('sends the state, nonce and PKCE challenge, never the verifier', () => {
        const params = new URL(authorizeUrl(google, options)).searchParams;
        expect(params.get('state')).toBe('s');
        expect(params.get('nonce')).toBe('n');
        expect(params.get('code_challenge_method')).toBe('S256');
        expect([...params.values()]).not.toContain('v');
        expect(params.get('access_type')).toBeNull();
    });
    it('asks for lasting access only for the household account, and a form POST for Apple', () => {
        expect(new URL(authorizeUrl(google, { ...options, offline: true })).searchParams.get('access_type')).toBe('offline');
        expect(new URL(authorizeUrl(appleConfig, options)).searchParams.get('response_mode')).toBe('form_post');
    });
});

describe('exchangeCode', () => {
    it('reports only the status of a refusal', async () => {
        const fetcher = vi.fn(async () => new Response('{"refresh_token":"secret"}', { status: 400 }));
        await expect(exchangeCode(google, { code: 'c', redirectUri: 'r', verifier: 'v' }, fetcher)).rejects.toThrow('token endpoint answered 400');
    });
});

describe('verifyIdToken', () => {
    const verify = (token: string, config = google, nonce = 'n') => verifyIdToken(config, token, nonce, keys);

    it('reads who it is from a valid token', async () => {
        await expect(verify(sign({}))).resolves.toEqual({ subject: '42', email: 'anna@example.com', name: 'Anna' });
    });

    it.each([
        ['another key', () => sign({}, stranger.privateKey)],
        ['another application', () => sign({ aud: 'other' })],
        ['another issuer', () => sign({ iss: 'https://evil.example' })],
        ['another attempt', () => sign({ nonce: 'x' })],
        ['the past', () => sign({}, privateKey, { expiresIn: '-10m' })],
        ['no signature', () => jwt.sign({ sub: '42' }, '', { algorithm: 'none', keyid: 'k1' })],
        ['an unknown key id', () => sign({}, privateKey, { keyid: 'k2' })],
    ])('refuses a token from %s', async (_label, make) => {
        await expect(verify(make())).rejects.toMatchObject({ key: 'provider' });
    });

    it('refuses an address the provider has not checked', async () => {
        await expect(verify(sign({ email_verified: false }))).rejects.toMatchObject({ key: 'no_email' });
    });

    it('ties a Microsoft issuer to the tenant in the token', async () => {
        const base = { aud: 'm-id', tid: 'tenant-1', email_verified: undefined };
        await expect(verify(sign({ ...base, iss: 'https://login.microsoftonline.com/tenant-1/v2.0' }), microsoft)).resolves.toMatchObject({ subject: '42' });
        await expect(verify(sign({ ...base, iss: 'https://login.microsoftonline.com/tenant-2/v2.0' }), microsoft)).rejects.toMatchObject({ key: 'provider' });
    });
});

describe('iCloud', () => {
    it('takes an app-specific password, and refuses a normal one', () => {
        expect(cleanAppPassword(' ABCD-efgh-ijkl-mnop ')).toBe('abcd-efgh-ijkl-mnop');
        expect(cleanAppPassword('abcdefghijklmnop')).toBe('abcd-efgh-ijkl-mnop');
        expect(cleanAppPassword('MyPassword123!')).toBeNull();
        expect(cleanAppPassword(undefined)).toBeNull();
    });
    it('tells a refusal from a breakdown', async () => {
        const answer = (status: number) => async () => new Response(null, { status });
        await expect(checkICloud('a@icloud.com', 'x', answer(207))).resolves.toBe(true);
        await expect(checkICloud('a@icloud.com', 'x', answer(401))).resolves.toBe(false);
        await expect(checkICloud('a@icloud.com', 'x', answer(503))).rejects.toThrow('503');
    });
});
