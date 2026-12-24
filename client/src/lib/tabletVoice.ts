import { api } from './api';

/** Several tablets in one home: one speaks (server/src/lib/tabletVoice). Without an answer this one does: twice is better than not at all. */
const ANSWER_MS = 1_500;
interface Turn { speak: boolean; wait: number }

async function claim(person: string | null, question: string, last: boolean): Promise<Turn> {
    const asked = api.as(person).post<{ data?: Turn }>('/api/kiosk/day-book/voice/claim', { question, last }).then((r) => r.data ?? { speak: true, wait: 0 });
    const slow = new Promise<Turn>((resolve) => setTimeout(() => resolve({ speak: true, wait: 0 }), ANSWER_MS));
    try { return await Promise.race([asked, slow]); } catch { return { speak: true, wait: 0 }; }
}
/** True when this tablet may say it. The one touched last is let through first. */
export async function mySpeech(person: string | null, question: string): Promise<boolean> {
    const first = await claim(person, question, false);
    if (first.speak || !first.wait) return first.speak;
    await new Promise((resolve) => setTimeout(resolve, first.wait));
    return (await claim(person, question, true)).speak;
}
