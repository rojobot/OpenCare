import { query } from '../db';
import { IMAGE_DATA_URL_REGEX } from './dataUrls';

/**
 * Words and photos the family send to the resident's own screen. They are kept
 * apart from the carers' chat (messages), which talks about the resident.
 */
export const MAX_TEXT = 300;
export const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;
/** What the resident can answer with one touch, until Rex can take their words. */
export const REPLIES = ['thanks', 'love', 'call'] as const;
export type TabletReply = (typeof REPLIES)[number];
export const isReply = (value: unknown): value is TabletReply => (REPLIES as readonly unknown[]).includes(value);

const COLUMNS = `id, author_user_id, author_name, content, photo IS NOT NULL AS has_photo, created_at, seen_at, reply`;

/** null: no photo. undefined: not an acceptable one. */
export function cleanPhoto(value: unknown): string | null | undefined {
    if (value === undefined || value === null || value === '') return null;
    const match = typeof value === 'string' ? IMAGE_DATA_URL_REGEX.exec(value) : null;
    return match && (match[2].length * 3) / 4 <= MAX_PHOTO_BYTES ? value as string : undefined;
}

export const listTabletMessages = async (circleId: string) =>
    (await query(`SELECT ${COLUMNS} FROM tablet_messages WHERE circle_id = $1 ORDER BY created_at DESC LIMIT 50`, [circleId])).rows;

/** For the tablet: what has not been read yet, oldest first, and the photos for its frame. */
export async function messagesForTablet(circleId: string) {
    const [unread, photos] = await Promise.all([
        query(`SELECT ${COLUMNS} FROM tablet_messages WHERE circle_id = $1 AND seen_at IS NULL ORDER BY created_at LIMIT 10`, [circleId]),
        query(`SELECT id, author_name FROM tablet_messages WHERE circle_id = $1 AND photo IS NOT NULL ORDER BY created_at DESC LIMIT 30`, [circleId]),
    ]);
    return { messages: unread.rows, photos: photos.rows };
}

export async function loadPhoto(circleId: string, id: string): Promise<{ type: string; bytes: Buffer } | null> {
    const result = await query('SELECT photo FROM tablet_messages WHERE id = $1 AND circle_id = $2', [id, circleId]);
    const match = IMAGE_DATA_URL_REGEX.exec(result.rows[0]?.photo ?? '');
    return match ? { type: match[1], bytes: Buffer.from(match[2], 'base64') } : null;
}
