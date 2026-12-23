import { Router, Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { query, getClient } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { openSession } from '../lib/sessions';
import { circleMiddleware, requireAdmin, CircleRequest } from '../middleware/circle';
import { normalizeEmail } from '../lib/normalize';
import { getAppUrl } from '../lib/mailer';
import { encryptCredentials, decryptCredentials } from '../utils/crypto';
import { langFromRequest, t, type Lang } from '../lib/i18n';
import logger from '../lib/logger';
import {
    ACCOUNT_FEATURES, enabledProviders, householdScopes, isOAuthProvider, missingFeatures,
    passwordLoginEnabled, providerConfig, type OAuthProvider,
} from '../lib/oauth/providers';
import { authorizeUrl, exchangeCode, OAuthError, randomToken, sha256, verifyIdToken, type VerifiedIdentity } from '../lib/oauth/flow';
import { checkICloud, cleanAppPassword, ICLOUD_FEATURES } from '../lib/oauth/icloud';

/**
 * Sign-in with Google, Apple or Microsoft, and the household account.
 *
 * The provider sends the browser back to /callback, which only checks the answer
 * and parks it (oauth_handoffs) behind a one-time code. The page then finishes
 * with that code AND the secret it kept since the start, so a link prepared by
 * somebody else can neither sign a person in nor connect an account for them.
 */

const FLOW_MINUTES = 10;
const HANDOFF_MINUTES = 2;
const USER_FIELDS = ['id', 'email', 'name', 'language', 'avatar_url', 'phone', 'share_phone'];
type Purpose = 'signin' | 'link' | 'household';
const LANDING: Record<Purpose, string> = { signin: '/', link: '/settings', household: '/integrations' };

interface Handoff {
    provider: OAuthProvider;
    identity: VerifiedIdentity;
    inviteToken: string | null;
    refreshToken?: string;
    scope?: string;
}

const redirectUri = (provider: OAuthProvider): string => `${getAppUrl()}/api/auth/oauth/callback/${provider}`;

const serverError = (res: Response, event: string, error: unknown): Response => {
    logger.error(event, { error: error instanceof Error ? error.message : String(error) });
    return res.status(500).json({ success: false, error: 'Internal server error' });
};

async function startFlow(provider: unknown, purpose: Purpose, extra: {
    userId?: string; circleId?: string; inviteToken?: string | null;
} = {}): Promise<{ url: string; secret: string } | null> {
    const config = isOAuthProvider(provider) ? providerConfig(provider) : null;
    if (!config || (purpose === 'household' && Object.keys(config.featureScopes).length === 0)) return null;
    const [state, nonce, verifier, secret] = [randomToken(), randomToken(), randomToken(), randomToken()];
    await query('DELETE FROM oauth_flows WHERE expires_at < NOW()');
    await query('DELETE FROM oauth_handoffs WHERE expires_at < NOW()');
    await query(
        `INSERT INTO oauth_flows (state_hash, provider, purpose, nonce, verifier, secret_hash, user_id, circle_id, invite_token, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW() + make_interval(mins => $10))`,
        [sha256(state), config.id, purpose, nonce, verifier, sha256(secret), extra.userId ?? null, extra.circleId ?? null, extra.inviteToken ?? null, FLOW_MINUTES]
    );
    const url = authorizeUrl(config, {
        redirectUri: redirectUri(config.id), state, nonce, verifier,
        scopes: purpose === 'household' ? householdScopes(config) : config.signInScopes,
        offline: purpose === 'household',
    });
    return { url, secret };
}

/** Takes the parked answer once, for the browser that holds the secret. */
async function takeHandoff(body: unknown, purpose: Purpose, userId?: string, circleId?: string): Promise<Handoff | null> {
    const { code, secret } = (body ?? {}) as Record<string, unknown>;
    if (typeof code !== 'string' || typeof secret !== 'string' || !code || !secret) return null;
    const result = await query(
        `DELETE FROM oauth_handoffs
         WHERE code_hash = $1 AND secret_hash = $2 AND purpose = $3 AND expires_at > NOW()
           AND user_id IS NOT DISTINCT FROM $4::uuid AND circle_id IS NOT DISTINCT FROM $5::uuid
         RETURNING encrypted_payload`,
        [sha256(code), sha256(secret), purpose, userId ?? null, circleId ?? null]
    );
    const row = result.rows[0] as { encrypted_payload: string } | undefined;
    return row ? JSON.parse(decryptCredentials(row.encrypted_payload).payload) as Handoff : null;
}

const router = Router();

router.get('/providers', (_req, res) => {
    res.json({ success: true, data: { providers: enabledProviders(), password: passwordLoginEnabled() } });
});

router.post('/start', async (req, res) => {
    try {
        const { provider, inviteToken } = req.body ?? {};
        const invite = typeof inviteToken === 'string' && inviteToken.length <= 200 ? inviteToken : null;
        const started = await startFlow(provider, 'signin', { inviteToken: invite });
        if (!started) return res.status(400).json({ success: false, error: t(langFromRequest(req), 'oauth.unavailable') });
        return res.json({ success: true, data: started });
    } catch (error) {
        return serverError(res, 'oauth.start_failed', error);
    }
});

function sendBack(res: Response, purpose: Purpose, inviteToken: string | null, params: Record<string, string>): void {
    const path = inviteToken ? '/join' : LANDING[purpose];
    const search = new URLSearchParams({ ...(inviteToken ? { token: inviteToken } : {}), ...params });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // 303 turns Apple's POST into a plain page load.
    res.redirect(303, `${getAppUrl()}${path}?${search.toString()}`);
}

/** Apple sends the name once, beside the token and unsigned: good enough for a display name. */
function appleName(raw: unknown): string {
    try {
        const name = (JSON.parse(String(raw)) as { name?: { firstName?: unknown; lastName?: unknown } }).name;
        return [name?.firstName, name?.lastName].filter((part) => typeof part === 'string').join(' ').trim().slice(0, 100);
    } catch {
        return '';
    }
}

async function callback(req: Request, res: Response): Promise<void> {
    const provider = req.params.provider;
    const input = ((req.method === 'POST' ? req.body : req.query) ?? {}) as Record<string, unknown>;
    let purpose: Purpose = 'signin';
    let inviteToken: string | null = null;
    try {
        const config = isOAuthProvider(provider) ? providerConfig(provider) : null;
        if (!config || typeof input.state !== 'string') throw new OAuthError('expired');
        // Taking the row out makes every state usable once.
        const result = await query(
            `DELETE FROM oauth_flows WHERE state_hash = $1 AND provider = $2 AND expires_at > NOW()
             RETURNING purpose, nonce, verifier, secret_hash, user_id, circle_id, invite_token`,
            [sha256(input.state), config.id]
        );
        const flow = result.rows[0] as {
            purpose: Purpose; nonce: string; verifier: string; secret_hash: string;
            user_id: string | null; circle_id: string | null; invite_token: string | null;
        } | undefined;
        if (!flow) throw new OAuthError('expired');
        purpose = flow.purpose;
        inviteToken = flow.invite_token;
        if (typeof input.code !== 'string') throw new OAuthError('cancelled');

        const tokens = await exchangeCode(config, { code: input.code, redirectUri: redirectUri(config.id), verifier: flow.verifier });
        const identity = await verifyIdToken(config, tokens.id_token, flow.nonce);
        if (!identity.name && config.id === 'apple') identity.name = appleName(input.user);

        const handoff: Handoff = {
            provider: config.id, identity, inviteToken,
            ...(purpose === 'household' ? { refreshToken: tokens.refresh_token, scope: tokens.scope ?? '' } : {}),
        };
        const code = randomToken();
        await query(
            `INSERT INTO oauth_handoffs (code_hash, secret_hash, purpose, user_id, circle_id, encrypted_payload, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(mins => $7))`,
            [sha256(code), flow.secret_hash, purpose, flow.user_id, flow.circle_id, encryptCredentials({ payload: JSON.stringify(handoff) }), HANDOFF_MINUTES]
        );
        sendBack(res, purpose, inviteToken, { oauth: code });
    } catch (error) {
        const key = error instanceof OAuthError ? error.key : 'provider';
        logger.warn('oauth.callback_failed', { provider, key, error: error instanceof Error ? error.message : String(error) });
        sendBack(res, purpose, inviteToken, { oauth_error: key });
    }
}

router.get('/callback/:provider', callback);
router.post('/callback/:provider', callback);

interface Refusal { status: number; key: string }
interface InviteRow { id: string; circle_id: string; role: string; invitee_email: string | null }

/** A new account, under the same rules as sign-up: invited, open registration, or the very first one. */
async function createAccount(handoff: Handoff, email: string, lang: Lang): Promise<Refusal | { user: { id: string } }> {
    // Nobody knows this value, so no password opens the account.
    const unusablePassword = await bcrypt.hash(randomToken(), 12);
    const client = await getClient();
    try {
        await client.query('BEGIN');
        const refuse = async (status: number, key: string): Promise<Refusal> => {
            await client.query('ROLLBACK');
            return { status, key };
        };
        // Same address, other door: never merge on the address alone. Microsoft
        // does not check it, so doing so would hand over somebody else's account.
        const taken = await client.query('SELECT 1 FROM users WHERE LOWER(email) = $1', [email]);
        if (taken.rows.length > 0) return await refuse(409, 'oauth.emailInUse');

        let invite: InviteRow | undefined;
        if (handoff.inviteToken) {
            const found = await client.query(
                `SELECT id, circle_id, role, invitee_email FROM circle_invites
                 WHERE token = $1 AND status = 'pending' AND expires_at > NOW() FOR UPDATE`,
                [handoff.inviteToken]
            );
            invite = found.rows[0] as InviteRow | undefined;
            if (!invite) return await refuse(400, 'invites.invalidOrExpired');
            if (invite.invitee_email && normalizeEmail(invite.invitee_email) !== email) return await refuse(403, 'invites.reservedForOtherEmail');
        } else if (process.env.REGISTRATION_ENABLED !== 'true') {
            const anyone = await client.query('SELECT 1 FROM users LIMIT 1');
            if (anyone.rows.length > 0) return await refuse(403, 'oauth.inviteOnly');
        }

        const created = await client.query(
            `INSERT INTO users (email, password_hash, name, language) VALUES ($1, $2, $3, $4) RETURNING ${USER_FIELDS.join(', ')}`,
            [email, unusablePassword, handoff.identity.name || email.split('@')[0], lang]
        );
        const user = created.rows[0] as { id: string };
        await client.query('INSERT INTO user_identities (user_id, provider, subject) VALUES ($1, $2, $3)', [user.id, handoff.provider, handoff.identity.subject]);
        if (invite) {
            await client.query(
                'INSERT INTO circle_members (circle_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (circle_id, user_id) DO NOTHING',
                [invite.circle_id, user.id, invite.role]
            );
            await client.query("UPDATE circle_invites SET status = 'accepted' WHERE id = $1", [invite.id]);
        }
        await client.query('COMMIT');
        return { user };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}

/** Finishes a sign-in: a known person, or a new account. */
router.post('/exchange', async (req, res) => {
    const lang = langFromRequest(req);
    try {
        const handoff = await takeHandoff(req.body, 'signin');
        if (!handoff) return res.status(400).json({ success: false, error: t(lang, 'oauth.expired') });
        const known = await query(
            `SELECT ${USER_FIELDS.map((field) => `u.${field}`).join(', ')}
             FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = $1 AND i.subject = $2`,
            [handoff.provider, handoff.identity.subject]
        );
        const existing = known.rows[0] as { id: string } | undefined;
        if (existing) {
            // An invitation is then accepted on the /join page, like any existing account.
            return res.json({ success: true, data: { user: existing, token: await openSession(req, existing.id), created: false } });
        }
        const outcome = await createAccount(handoff, normalizeEmail(handoff.identity.email), lang);
        if ('key' in outcome) return res.status(outcome.status).json({ success: false, error: t(lang, outcome.key) });
        return res.json({ success: true, data: { user: outcome.user, token: await openSession(req, outcome.user.id), created: true } });
    } catch (error) {
        return serverError(res, 'oauth.exchange_failed', error);
    }
});

// ------------------------------------------------- linking a provider to an existing account
router.get('/links', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const result = await query('SELECT provider FROM user_identities WHERE user_id = $1 ORDER BY provider', [req.userId]);
        return res.json({ success: true, data: { linked: result.rows.map((row) => row.provider), providers: enabledProviders() } });
    } catch (error) {
        return serverError(res, 'oauth.links_failed', error);
    }
});

router.post('/links/start', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const started = await startFlow(req.body?.provider, 'link', { userId: req.userId });
        if (!started) return res.status(400).json({ success: false, error: t(langFromRequest(req), 'oauth.unavailable') });
        return res.json({ success: true, data: started });
    } catch (error) {
        return serverError(res, 'oauth.start_failed', error);
    }
});

router.post('/links/complete', authMiddleware, async (req: AuthRequest, res) => {
    const lang = langFromRequest(req);
    try {
        const handoff = await takeHandoff(req.body, 'link', req.userId);
        if (!handoff) return res.status(400).json({ success: false, error: t(lang, 'oauth.expired') });
        const saved = await query(
            'INSERT INTO user_identities (user_id, provider, subject) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING provider',
            [req.userId, handoff.provider, handoff.identity.subject]
        );
        if (saved.rows.length === 0) return res.status(409).json({ success: false, error: t(lang, 'oauth.alreadyLinked') });
        return res.json({ success: true, data: { provider: handoff.provider } });
    } catch (error) {
        return serverError(res, 'oauth.link_failed', error);
    }
});

// ------------------------------------------------- household account
export const householdRouter = Router();
householdRouter.use(authMiddleware, circleMiddleware, requireAdmin);

const saveAccount = async (req: CircleRequest, account: {
    provider: OAuthProvider; email: string; features: readonly string[]; credentials: Record<string, string>;
}): Promise<unknown> => {
    const result = await query(
        `INSERT INTO household_accounts (circle_id, provider, email, features, encrypted_credentials, connected_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (circle_id) DO UPDATE SET provider = EXCLUDED.provider, email = EXCLUDED.email, features = EXCLUDED.features,
             encrypted_credentials = EXCLUDED.encrypted_credentials, connected_by = EXCLUDED.connected_by, connected_at = CURRENT_TIMESTAMP
         RETURNING provider, email, features, connected_at`,
        [req.circleId, account.provider, account.email, account.features, encryptCredentials(account.credentials), req.userId]
    );
    return result.rows[0];
};

householdRouter.get('/', async (req: CircleRequest, res) => {
    try {
        const result = await query('SELECT provider, email, features, connected_at FROM household_accounts WHERE circle_id = $1', [req.circleId]);
        // iCloud needs no server settings: it goes through an app-specific password.
        const providers = [...enabledProviders().filter((id) => id !== 'apple'), 'apple'];
        return res.json({ success: true, data: { account: result.rows[0] ?? null, providers, features: ACCOUNT_FEATURES } });
    } catch (error) {
        return serverError(res, 'household.read_failed', error);
    }
});

householdRouter.post('/start', async (req: CircleRequest, res) => {
    try {
        const started = await startFlow(req.body?.provider, 'household', { userId: req.userId, circleId: req.circleId });
        if (!started) return res.status(400).json({ success: false, error: t(langFromRequest(req), 'oauth.unavailable') });
        return res.json({ success: true, data: started });
    } catch (error) {
        return serverError(res, 'household.start_failed', error);
    }
});

/** Google can withdraw the permission from here; Microsoft and Apple only from the person's own account page. */
async function revoke(provider: OAuthProvider, refreshToken: string | undefined): Promise<void> {
    if (provider !== 'google' || !refreshToken) return;
    await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken }).toString(),
        signal: AbortSignal.timeout(10_000),
    }).catch((error: unknown) => {
        logger.warn('household.revoke_failed', { error: error instanceof Error ? error.message : String(error) });
    });
}

householdRouter.post('/complete', async (req: CircleRequest, res) => {
    const lang = langFromRequest(req);
    try {
        const handoff = await takeHandoff(req.body, 'household', req.userId, req.circleId);
        const config = handoff ? providerConfig(handoff.provider) : null;
        if (!handoff || !config) return res.status(400).json({ success: false, error: t(lang, 'oauth.expired') });
        const missing = missingFeatures(config, handoff.scope ?? '');
        if (missing.length > 0 || !handoff.refreshToken) {
            // All or nothing: a half-connected account fails later, and silently.
            // Nothing is revoked: Google would also end a connection already in use.
            return res.status(400).json({ success: false, error: t(lang, 'oauth.missingAccess'), missing });
        }
        const account = await saveAccount(req, {
            provider: handoff.provider, email: normalizeEmail(handoff.identity.email), features: ACCOUNT_FEATURES,
            credentials: { refresh_token: handoff.refreshToken },
        });
        return res.json({ success: true, data: { account } });
    } catch (error) {
        return serverError(res, 'household.complete_failed', error);
    }
});

householdRouter.post('/apple', async (req: CircleRequest, res) => {
    const lang = langFromRequest(req);
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
    const password = cleanAppPassword(req.body?.app_password);
    if (!email.includes('@') || email.includes(':') || email.length > 255 || !password) {
        return res.status(400).json({ success: false, error: t(lang, 'oauth.appPasswordForm') });
    }
    let accepted: boolean;
    try {
        accepted = await checkICloud(email, password);
    } catch (error) {
        logger.warn('household.icloud_unreachable', { error: error instanceof Error ? error.message : String(error) });
        return res.status(502).json({ success: false, error: t(lang, 'oauth.icloudUnreachable') });
    }
    if (!accepted) return res.status(400).json({ success: false, error: t(lang, 'oauth.appPasswordRefused') });
    try {
        const account = await saveAccount(req, { provider: 'apple', email, features: ICLOUD_FEATURES, credentials: { app_password: password } });
        return res.json({ success: true, data: { account } });
    } catch (error) {
        return serverError(res, 'household.complete_failed', error);
    }
});

householdRouter.delete('/', async (req: CircleRequest, res) => {
    try {
        const result = await query('DELETE FROM household_accounts WHERE circle_id = $1 RETURNING provider, encrypted_credentials', [req.circleId]);
        const row = result.rows[0] as { provider: OAuthProvider; encrypted_credentials: string } | undefined;
        if (row) {
            let token: string | undefined;
            try {
                token = decryptCredentials(row.encrypted_credentials).refresh_token;
            } catch {
                logger.warn('household.undecryptable', { provider: row.provider });
            }
            await revoke(row.provider, token);
        }
        return res.json({ success: true });
    } catch (error) {
        return serverError(res, 'household.disconnect_failed', error);
    }
});

export default router;
