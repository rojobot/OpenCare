import type { BookEvent, BookIntake, DayBookData, Owner } from './dayBook';

/**
 * A tablet shared by a couple: two days become one page. Every line keeps its owner, so
 * that a tick can only reach the person it belongs to. What both have (Tom comes to
 * lunch) is one line, with no name on it. Pure functions (tests/client/household).
 */
export interface Home { owner: Owner; data: DayBookData; intakes: BookIntake[]; events: BookEvent[] }

const plain = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, ' ');

function together<T extends { who?: Owner }>(homes: Home[], of: (home: Home) => T[], same: (entry: T) => string): T[] {
    const found = new Map<string, { entry: T; owners: Set<string> }>();
    for (const home of homes) {
        for (const entry of of(home)) {
            const key = same(entry);
            const there = found.get(key);
            // The same line twice for one person stays twice.
            if (there && !there.owners.has(home.owner.id)) { there.owners.add(home.owner.id); there.entry = { ...there.entry, who: undefined }; } else {
                found.set(there ? `${key} ${found.size}` : key, { entry: { ...entry, who: home.owner }, owners: new Set([home.owner.id]) });
            }
        }
    }
    return [...found.values()].map((x) => x.entry);
}
const byStart = (a: BookEvent, b: BookEvent): number => new Date(a.start_time).getTime() - new Date(b.start_time).getTime();
const sameEvent = (e: BookEvent): string => `${plain(e.title)} ${new Date(e.start_time).getTime()}`;

/** What the Today, People, Notes and shopping pages show. Health and My information stay with one person at a time. */
export function mergeHomes(homes: Home[]): { data: DayBookData; events: BookEvent[] } {
    const [first] = homes;
    if (homes.length < 2) return { data: first.data, events: first.events };
    return {
        events: together(homes, (h) => h.events, sameEvent).sort(byStart),
        data: {
            ...first.data,
            routine: [], medicines: [], allergies: [], lists: [], visit: null, checkin: null,
            messages: homes.flatMap((h) => h.data.messages.map((m) => ({ ...m, who: h.owner }))).sort((a, b) => a.created_at.localeCompare(b.created_at)),
            photos: homes.flatMap((h) => h.data.photos.map((p) => ({ ...p, who: h.owner }))),
            upcoming: together(homes, (h) => h.data.upcoming, sameEvent).sort(byStart),
            notes: together(homes, (h) => h.data.notes, (n) => `${plain(n.author_name)} ${plain(n.content)}`),
            // Never merged: a tick must go to the list the item is on.
            shopping: homes.flatMap((h) => h.data.shopping.map((i) => ({ ...i, who: h.owner }))).sort((a, b) => Number(a.is_checked) - Number(b.is_checked)),
            vitals: homes.flatMap((h) => h.data.vitals.map((v) => ({ ...v, who: h.owner }))),
            people: together(homes, (h) => h.data.people, (p) => (p.phone ? p.phone.replace(/\D/g, '').slice(-10) : plain(p.name))).sort((a, b) => Number(b.first ?? false) - Number(a.first ?? false)),
            emergency: homes.map((h) => h.data.emergency).find(Boolean) ?? null,
        },
    };
}

const words = (text: string): string[] => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
/** Whose name is in the sentence; null when it is nobody's, or both. As on the server (lib/tabletPeople). */
export function namedIn(text: string, people: Owner[]): Owner | null {
    const said = new Set(words(text));
    const found = people.filter((p) => { const own = words(p.name); return own.length > 0 && own.every((w) => said.has(w)); });
    return found.length === 1 ? found[0] : null;
}
/** The consonants a name is made of: the recogniser writes "Ken" as "can" and "Joan" as "john". */
const sound = (text: string): string => words(text).join('').replace(/ph/g, 'f').replace(/g(?=[eiy])|dg/g, 'j').replace(/x/g, 'ks').replace(/[cq]/g, 'k').replace(/z/g, 's').replace(/[aeiouhwy]/g, '').replace(/(.)\1+/g, '$1');
const AROUND = /^((yes|yeah|yep|it s|its|it is|this is|that s|i m|i am|for|me) )*|( (yes|yeah|did|here|please|speaking))+$/g;
/** The answer to "who?": a name, or, when nothing else was said, what sounds like one. */
export function whoSaid(text: string, people: Owner[]): Owner | null {
    const exact = namedIn(text, people);
    if (exact) return exact;
    const said = words(text);
    if (people.some((p) => words(p.name).every((w) => said.includes(w)))) return null;
    const rest = `${said.join(' ')} `.replace(AROUND, '').trim().replace(AROUND, '').trim();
    // "Yes I can" is not Ken.
    if (!rest || rest.split(' ').length > 3 || /\bi\b/.test(rest)) return null;
    const found = people.filter((p) => sound(p.name).length > 1 && sound(p.name) === sound(rest));
    return found.length === 1 ? found[0] : null;
}
/** The sentence without that name: "Ken, I fell" leaves "I fell". */
export const withoutName = (text: string, person: Owner): string => {
    const own = new Set(words(person.name));
    return text.split(/\s+/).filter((w) => !own.has(words(w)[0] ?? '')).join(' ').replace(/^((it s|it's|it is|this is|i am|i'm|for|and|is) ?)+$/i, '').trim();
};
