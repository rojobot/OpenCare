import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { BookEvent, BookIntake, DayBookData, Owner } from '../../lib/dayBook';
import type { Home } from '../../lib/household';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';

export const EMPTY: DayBookData = { checkin: null, visit: null, messages: [], photos: [], routine: [], upcoming: [], allergies: [], medicines: [], vitals: [], notes: [], shopping: [], people: [], me: { name: '', address: null, phone: null }, lists: [], emergency: null };
/** The first answer says who uses this tablet. Without it the page starts anyway. */
const START_ANYWAY_MS = 6_000;

interface Loaded { data: DayBookData; intakes: BookIntake[]; events: BookEvent[] }
interface Options {
    /** Everybody this tablet shows, the one it was paired for first. null until the server has said. */
    people: Owner[] | null;
    /** The first person's day, loaded by the page around this one. */
    intakes: BookIntake[];
    events: BookEvent[];
    onFail: () => void;
}

/** The day of everybody who uses this tablet. */
export function useHomes({ people, intakes, events, onFail }: Options) {
    const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
    const [late, setLate] = useState(false);
    const known = people !== null || late;
    const owners = useMemo<Owner[]>(() => (people?.length ? people : [{ id: '', name: '', at: 0 }]), [people]);
    const failed = useRef(onFail);
    failed.current = onFail;

    useEffect(() => {
        if (people !== null) return;
        const id = setTimeout(() => setLate(true), START_ANYWAY_MS);
        return () => clearTimeout(id);
    }, [people]);

    const load = useCallback(async () => {
        if (!known) return;
        await Promise.all(owners.map(async (owner, at) => {
            const own = api.as(owners.length > 1 ? owner.id : null);
            try {
                const [book, today] = await Promise.all([
                    own.get<{ success: boolean; data?: Partial<DayBookData> }>('/api/kiosk/day-book'),
                    at === 0 ? null : own.get<{ data?: { intakes_today?: BookIntake[]; events_today?: BookEvent[] } }>('/api/kiosk/today'),
                ]);
                if (book.success) setLoaded((all) => ({ ...all, [owner.id]: { data: { ...EMPTY, ...book.data }, intakes: today?.data?.intakes_today ?? [], events: today?.data?.events_today ?? [] } }));
            } catch { failed.current(); }
        }));
    }, [known, owners]);
    // The parent reloads its part every five minutes and on every change: follow it.
    useEffect(() => { void load(); }, [load, intakes, events]);
    const again = () => void load();
    useWebSocketUpdates('tasks', again);
    useWebSocketUpdates('shopping', again);
    useWebSocketUpdates('notes', again);
    useWebSocketUpdates('vitals', again);
    useWebSocketUpdates('contacts', again);
    useWebSocketUpdates('info_lists', again);
    useWebSocketUpdates('tablet_messages', again);
    useWebSocketUpdates('presence', again);
    useWebSocketUpdates('medications', again);

    const homes = useMemo<Home[]>(() => owners.map((owner, at) => {
        const own = loaded[owner.id];
        return { owner, data: own?.data ?? EMPTY, intakes: at === 0 ? intakes : own?.intakes ?? [], events: at === 0 ? events : own?.events ?? [] };
    }), [owners, loaded, intakes, events]);
    return { homes, load, ready: owners.some((o) => loaded[o.id]) };
}
