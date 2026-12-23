import { createHash, createPublicKey, randomBytes, timingSafeEqual, type JsonWebKey } from 'crypto';
import jwt from 'jsonwebtoken';
import type { ProviderConfig } from './providers';

const TIMEOUT_MS = 10_000;
const KEYS_TTL_MS = 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const randomToken = (): string => randomBytes(32).toString('base64url');
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const sameText = (a: string, b: string): boolean => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

/** What went wrong, as a key the interface translates. Never the provider's own text. */
export type OAuthErrorKey = 'cancelled' | 'expired' | 'provider' | 'no_email';
export class OAuthError extends Error {
    constructor(public readonly key: OAuthErrorKey, detail?: string) {
        super(detail ?? key);
        this.name = 'OAuthError';
    }
}

export function authorizeUrl(config: ProviderConfig, options: {
    redirectUri: string; state: string; nonce: string; verifier: string; scopes: string[]; offline: boolean;
}): string {
    const params: Record<string, string> = {
        client_id: config.clientId,
        redirect_uri: options.redirectUri,
        response_type: 'code',
        scope: options.scopes.join(' '),
        state: options.state,
        nonce: options.nonce,
        ...(config.formPost ? { response_mode: 'form_post' } : {}),
        ...(config.pkce ? {
            code_challenge: createHash('sha256').update(options.verifier).digest('base64url'),
            code_challenge_method: 'S256',
        } : {}),
        // A shared family tablet may be signed in as somebody else: always ask which account.
        ...(options.offline ? config.offlineParams : config.id === 'apple' ? {} : { prompt: 'select_account' }),
    };
    return `${config.authorizeUrl}?${new URLSearchParams(params).toString()}`;
}

export interface TokenSet {
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
}

export async function exchangeCode(
    config: ProviderConfig,
    options: { code: string; redirectUri: string; verifier: string },
    fetcher: Fetcher = fetch,
): Promise<TokenSet> {
    const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: options.code,
        redirect_uri: options.redirectUri,
        client_id: config.clientId,
        client_secret: config.clientSecret(),
    });
    if (config.pkce) body.set('code_verifier', options.verifier);
    const response = await fetcher(config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The answer can hold tokens: only the status is ever reported.
    if (!response.ok) throw new OAuthError('provider', `token endpoint answered ${response.status}`);
    return await response.json() as TokenSet;
}

type SigningKey = JsonWebKey & { kid?: string };
const keyCache = new Map<string, { at: number; keys: SigningKey[] }>();

async function signingKey(config: ProviderConfig, kid: string, fetcher: Fetcher): Promise<SigningKey> {
    const find = (keys: SigningKey[] | undefined) => keys?.find((key) => key.kid === kid && key.kty === 'RSA');
    const cached = keyCache.get(config.jwksUrl);
    const hit = cached && Date.now() - cached.at < KEYS_TTL_MS ? find(cached.keys) : undefined;
    if (hit) return hit;
    const response = await fetcher(config.jwksUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new OAuthError('provider', `key endpoint answered ${response.status}`);
    const { keys } = await response.json() as { keys?: SigningKey[] };
    keyCache.set(config.jwksUrl, { at: Date.now(), keys: keys ?? [] });
    const found = find(keys);
    if (!found) throw new OAuthError('provider', 'unknown signing key');
    return found;
}

export interface VerifiedIdentity {
    subject: string;
    email: string;
    name: string;
}

/** Checks the signature, issuer, audience, expiry and nonce, then reads who it is. */
export async function verifyIdToken(
    config: ProviderConfig,
    idToken: string | undefined,
    nonce: string,
    fetcher: Fetcher = fetch,
): Promise<VerifiedIdentity> {
    const header = idToken ? jwt.decode(idToken, { complete: true })?.header : undefined;
    if (!idToken || !header?.kid || header.alg !== 'RS256') throw new OAuthError('provider', 'unusable identity token');
    const key = await signingKey(config, header.kid, fetcher);
    let claims: Record<string, unknown>;
    try {
        claims = jwt.verify(idToken, createPublicKey({ key, format: 'jwk' }), {
            algorithms: ['RS256'], audience: config.clientId, clockTolerance: 60,
        }) as Record<string, unknown>;
    } catch (error) {
        throw new OAuthError('provider', error instanceof Error ? error.message : 'identity token refused');
    }
    if (typeof claims.exp !== 'number') throw new OAuthError('provider', 'identity token without an expiry');
    if (typeof claims.iss !== 'string' || !config.issuerOk(claims.iss, claims)) throw new OAuthError('provider', 'wrong issuer');
    if (typeof claims.nonce !== 'string' || !sameText(claims.nonce, nonce)) throw new OAuthError('provider', 'wrong nonce');
    if (typeof claims.sub !== 'string' || !claims.sub) throw new OAuthError('provider', 'no subject');

    // Google says when it has not checked the address. Microsoft never vouches for
    // it, which is why an address alone never opens an existing account (routes/oauth).
    const checked = claims.email_verified;
    const usable = checked === undefined || checked === true || checked === 'true';
    const email = [claims.email, claims.preferred_username]
        .find((item): item is string => typeof item === 'string' && item.length <= 255 && EMAIL_RE.test(item));
    if (!email || !usable) throw new OAuthError('no_email');
    return { subject: claims.sub, email, name: typeof claims.name === 'string' ? claims.name.trim().slice(0, 100) : '' };
}
