import { query } from '../db';

/**
 * Information lists: "Bin days", "How to use the washing machine". The family write
 * them; the resident reads them on the tablet and cannot change them.
 */
export const MAX_TITLE = 60;
export const MAX_ITEMS = 60;
export const MAX_LISTS = 30;
const MAX_ITEM = 200;
const MAX_DETAIL = 300;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export interface InfoItem { text: string; detail: string; date: string | null }
export interface InfoListInput { title: string; on_tablet: boolean; items: InfoItem[] }

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** null when something is wrong: a list is never saved with a line quietly cut or dropped. Empty lines are only spacing. */
export function cleanInfoList(body: unknown): InfoListInput | null {
    const { title, on_tablet, items } = (body ?? {}) as Record<string, unknown>;
    const name = clean(title);
    if (!name || name.length > MAX_TITLE || !Array.isArray(items) || items.length > MAX_ITEMS) return null;
    const out: InfoItem[] = [];
    for (const raw of items) {
        const item = (raw ?? {}) as Record<string, unknown>;
        const text = clean(item.text), detail = clean(item.detail);
        const date = clean(item.date) || null;
        if (!text && !detail && !date) continue;
        if (!text || text.length > MAX_ITEM || detail.length > MAX_DETAIL || (date && !DATE_RE.test(date))) return null;
        out.push({ text, detail, date });
    }
    return { title: name, on_tablet: on_tablet !== false, items: out };
}

export const LIST_COLUMNS = 'id, title, on_tablet, items, version, updated_by_name, updated_at';

/** For the tablet: lists meant for it that have something in them. */
export const listsForTablet = async (circleId: string) =>
    (await query(
        `SELECT id, title, items, updated_by_name, updated_at FROM info_lists
         WHERE circle_id = $1 AND on_tablet AND jsonb_array_length(items) > 0 ORDER BY LOWER(title) LIMIT ${MAX_LISTS}`,
        [circleId]
    )).rows;
