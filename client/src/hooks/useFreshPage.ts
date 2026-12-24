import { useEffect, useRef } from 'react';
import { getQueueSize } from '../lib/offlineQueue';

/**
 * A tablet on the wall stays open for weeks. When the server has a new version of the
 * app, the page loads it by itself, at a moment when nobody is using the screen.
 */
const CHECK_EVERY_MS = 10 * 60_000;
const LOOK_EVERY_MS = 30_000;
const TRIED_KEY = 'opencare.freshTried';

/** The app's own script, whose name changes with every version. */
export const scriptOf = (html: string): string | null => /<script[^>]+src="([^"]*\/assets\/index-[^"]+\.js)"/.exec(html)?.[1] ?? null;

/** What the server serves now, once all of it is there; null when that is the page already open, or cannot be known. */
async function newerScript(): Promise<string | null> {
    const own = scriptOf(document.documentElement.outerHTML);
    if (!own) return null;
    const page = await fetch(`/index.html?at=${Date.now()}`, { cache: 'no-store' });
    const next = page.ok ? scriptOf(await page.text()) : null;
    if (!next || next === own) return null;
    // Halfway through an update the page may name a file that has not arrived yet.
    const file = await fetch(next, { method: 'HEAD', cache: 'no-store' });
    return file.ok && (file.headers.get('content-type') ?? '').includes('javascript') ? next : null;
}

/** `idleMs`: how long the screen must have been left alone, or null while it must not reload at all. */
export function useFreshPage(idleMs: number | null): void {
    const idle = useRef(idleMs);
    idle.current = idleMs;
    useEffect(() => {
        let touched = Date.now();
        let checked = 0;
        let next: string | null = null;
        let gone = false;
        const touch = () => { touched = Date.now(); };
        const look = async () => {
            if (Date.now() - checked >= CHECK_EVERY_MS) {
                checked = Date.now();
                next = await newerScript().catch(() => null);
            }
            if (gone || !next || idle.current === null || Date.now() - touched < idle.current) return;
            if (!navigator.onLine || getQueueSize() > 0) return;
            try {
                // Once per version: if the old page comes back all the same, it is left in peace.
                if (sessionStorage.getItem(TRIED_KEY) === next) return;
                sessionStorage.setItem(TRIED_KEY, next);
            } catch { return; }
            window.location.reload();
        };
        const back = () => { if (document.visibilityState === 'visible') { checked = 0; void look(); } };
        const timer = setInterval(() => void look(), LOOK_EVERY_MS);
        document.addEventListener('pointerdown', touch, true);
        document.addEventListener('keydown', touch, true);
        document.addEventListener('visibilitychange', back);
        window.addEventListener('online', back);
        return () => {
            gone = true;
            clearInterval(timer);
            document.removeEventListener('pointerdown', touch, true);
            document.removeEventListener('keydown', touch, true);
            document.removeEventListener('visibilitychange', back);
            window.removeEventListener('online', back);
        };
    }, []);
}
