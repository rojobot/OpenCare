/**
 * Several tablets in one home ask the same thing at the same moment. One speaks, the
 * others only show the card. Kept in memory: after a restart the worst case is that two
 * tablets speak once. A tablet that cannot reach the server speaks, rather than nobody.
 */
const QUESTION_MS = 10 * 60_000;
const NAME_MS = 4_000;
const NEAR_MS = 2 * 60 * 60_000;
const ANSWERED_MS = 12 * 60 * 60_000;
/** How long the tablet somebody touched last gets to speak first. */
export const YIELD_MS = 2_500;
const MAX_KEPT = 2_000;

const claims = new Map<string, { device: string; until: number }>();
const touches = new Map<string, number>();
const answered = new Map<string, number>();

function tidy(now: number): void {
    if (claims.size > MAX_KEPT) for (const [key, c] of claims) if (c.until < now) claims.delete(key);
    if (answered.size > MAX_KEPT) for (const [key, at] of answered) if (at < now - ANSWERED_MS) answered.delete(key);
}

export const touched = (device: string, now: number = Date.now()): void => { touches.set(device, now); };

/** `others`: the tablets of this home that are connected. `last`: it has waited, and now speaks unless another one did. */
export function claimVoice(key: string, device: string, others: string[], last: boolean, now: number = Date.now()): { speak: boolean; wait: number } {
    tidy(now);
    const held = claims.get(key);
    if (held && held.until > now) return { speak: held.device === device, wait: 0 };
    const name = key.endsWith(':name');
    if (!name && !last) {
        const mine = touches.get(device) ?? 0;
        const nearer = others.some((id) => id !== device && (touches.get(id) ?? 0) > Math.max(mine, now - NEAR_MS));
        if (nearer) return { speak: false, wait: YIELD_MS };
    }
    claims.set(key, { device, until: now + (name ? NAME_MS : QUESTION_MS) });
    return { speak: true, wait: 0 };
}

export const markAnswered = (circle: string, question: string, now: number = Date.now()): void => { tidy(now); answered.set(`${circle}:${question}`, now); };
/** With the circle in front: Joan's "not yet" at eight says nothing about Ken's pills at eight. */
export const answeredFor = (circle: string, now: number = Date.now()): string[] =>
    [...answered].filter(([key, at]) => key.startsWith(`${circle}:`) && at > now - ANSWERED_MS).map(([key]) => key);
