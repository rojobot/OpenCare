import { createHash } from 'crypto';
import type { Request } from 'express';
import type { WebSocket } from 'ws';
import { query } from '../db';
import { generateToken } from '../middleware/auth';
import { broadcastToCircle, clients } from './broadcaster';
import { pick, pickLang } from './i18n';
import logger from './logger';
import { createNotification } from './notifications';

/**
 * Who is signed in, and on what. Only the kind of device and the time it was last
 * used are kept: never an address or a place.
 */
const BROWSERS: [RegExp, string][] = [[/edg/i, 'Edge'], [/opr|opera/i, 'Opera'], [/firefox|fxios/i, 'Firefox'], [/samsungbrowser/i, 'Samsung Internet'], [/chrome|crios/i, 'Chrome'], [/safari/i, 'Safari']];
const SYSTEMS: [RegExp, string][] = [[/ipad/i, 'iPad'], [/iphone/i, 'iPhone'], [/android/i, 'Android'], [/windows/i, 'Windows'], [/mac os/i, 'Mac'], [/linux|cros/i, 'Linux']];
const first = (list: [RegExp, string][], agent: string): string | null => list.find(([re]) => re.test(agent))?.[1] ?? null;
/** "Chrome, Windows". Empty when the browser does not say. */
export const deviceName = (agent: string | undefined): string => [first(BROWSERS, agent ?? ''), first(SYSTEMS, agent ?? '')].filter(Boolean).join(', ');

const deviceKey = (req: Request): string | null => {
    const id = req.headers['x-device-id'];
    return typeof id === 'string' && /^[\w-]{16,64}$/.test(id) ? createHash('sha256').update(id).digest('hex') : null;
};

/** Signs a person in on this device, and tells the administrators when the device is a new one. */
export async function openSession(req: Request, userId: string): Promise<string> {
    const key = deviceKey(req);
    const device = deviceName(req.headers['user-agent']);
    const { rows: before } = await query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE device_key = $2)::int AS known FROM user_sessions WHERE user_id = $1', [userId, key]);
    const { rows } = await query('INSERT INTO user_sessions (user_id, device, device_key) VALUES ($1, $2, $3) RETURNING id', [userId, device, key]);
    if (before[0].total > 0 && before[0].known === 0) {
        tellNewDevice(userId, device).catch((error: unknown) => logger.warn('sessions.tell_failed', { error: error instanceof Error ? error.message : String(error) }));
    }
    return generateToken(userId, rows[0].id as string);
}

async function tellNewDevice(userId: string, device: string): Promise<void> {
    const { rows } = await query(
        `SELECT DISTINCT ON (a.user_id) a.user_id, a.circle_id, u.language, me.name FROM circle_members m
         JOIN circle_members a ON a.circle_id = m.circle_id AND a.role = 'admin' JOIN users u ON u.id = a.user_id JOIN users me ON me.id = m.user_id
         WHERE m.user_id = $1`, [userId]
    );
    for (const row of rows as { user_id: string; circle_id: string; language: string; name: string }[]) {
        const lang = pickLang(row.language);
        await createNotification({
            userId: row.user_id, circleId: row.circle_id, type: 'new_device', url: '/around', tag: `new-device-${userId}`,
            title: pick(lang, { fr: 'Connexion sur un nouvel appareil', en: 'Sign-in on a new device', es: 'Inicio de sesión en un dispositivo nuevo', de: 'Anmeldung auf einem neuen Gerät' }),
            message: `${row.name}${device ? ` (${device})` : ''}. ${pick(lang, {
                fr: "Si ce n'est pas normal, déconnectez cet appareil.", en: 'If this looks wrong, sign that device out.',
                es: 'Si no le parece normal, cierre la sesión de ese dispositivo.', de: 'Wenn das nicht stimmt, melden Sie das Gerät ab.',
            })}`,
        });
    }
}

type SessionSocket = WebSocket & { sessionId?: string };
export const tagSocket = (ws: WebSocket, sessionId: string | undefined): void => { (ws as SessionSocket).sessionId = sessionId; };

export async function sessionEnded(sessionId: string | undefined): Promise<boolean> {
    if (!sessionId) return false;
    const { rows } = await query('SELECT revoked_at IS NOT NULL AS ended FROM user_sessions WHERE id = $1', [sessionId]);
    return rows[0]?.ended !== false;
}

/** Ends a session at once: its next request is refused and its live connection is closed. */
export async function endSession(sessionId: string): Promise<void> {
    const { rows } = await query('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1 AND revoked_at IS NULL RETURNING user_id', [sessionId]);
    clients.get(rows[0]?.user_id)?.forEach((ws) => { if ((ws as SessionSocket).sessionId === sessionId) ws.close(4001, 'Signed out'); });
}

/** Somebody arrived or left: the circles they belong to refresh "Who's around". */
export async function announce(userId: string): Promise<void> {
    const { rows } = await query('SELECT circle_id FROM circle_members WHERE user_id = $1', [userId]);
    await Promise.all(rows.map((r) => broadcastToCircle(r.circle_id, { type: 'update', entity: 'around', action: 'updated' })));
}
