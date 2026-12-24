import { query } from '../db';
import { pick, type Lang } from './i18n';
import { normalizeText } from './companionAnswers';
import { parseCommand } from './rexWords';

/**
 * A tablet shared by a couple. It stays paired with one circle; a member who manages
 * both circles can add the other person. Every record keeps its own circle: this file
 * only works out whose a sentence is, and never guesses when something would be written.
 */
export interface TabletPerson { circle_id: string; first_name: string }
/** The name the family gave the tablet. The one we made up says nothing about where it is. */
export const placeName = (name: string | undefined): string | null => {
    const own = name?.trim() ?? '';
    return own && own !== 'Tablette' && own !== 'Telephone' ? own : null;
};

/** In the order of `circles`: the person the tablet was paired for comes first. */
export async function loadPeople(circles: string[]): Promise<TabletPerson[]> {
    const { rows } = await query('SELECT circle_id, first_name FROM care_recipients WHERE circle_id = ANY($1::uuid[])', [circles]);
    const names = new Map((rows as TabletPerson[]).map((r) => [r.circle_id, r.first_name?.trim() ?? '']));
    return circles.map((id) => ({ circle_id: id, first_name: names.get(id) || 'Kiosk' }));
}

/** "Joan or Ken": for an alert sent before anybody has said who needs it. */
export const eitherName = (names: string[], lang: Lang): string => names.filter(Boolean).join(pick(lang, { fr: ' ou ', en: ' or ', es: ' o ', de: ' oder ' }));

const words = (text: string): string[] => normalizeText(text).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
/** The one person named in a sentence. null when nobody is named, or both are. */
export function namedIn(text: string, people: TabletPerson[]): TabletPerson | null {
    const said = new Set(words(text).flatMap((w) => (w.length > 2 && w.endsWith('s') ? [w, w.slice(0, -1)] : [w])));
    const found = people.filter((p) => { const own = words(p.first_name); return own.length > 0 && own.every((w) => said.has(w)); });
    // Two people with the same name cannot be told apart by it.
    return found.length === 1 ? found[0] : null;
}

/** The consonants a name is made of: the recogniser writes "Ken" as "can" and "Joan" as "john". */
const sound = (text: string): string => words(text).join('').replace(/ph/g, 'f').replace(/g(?=[eiy])|dg/g, 'j').replace(/x/g, 'ks').replace(/[cq]/g, 'k').replace(/z/g, 's').replace(/[aeiouhwy]/g, '').replace(/(.)\1+/g, '$1');
const AROUND = /^((yes|yeah|yep|it s|its|it is|this is|that s|i m|i am|for|me) )*|( (yes|yeah|did|here|please|speaking))+$/g;
/** The answer to "who?": a name, or, when nothing else was said, what sounds like one. */
export function whoSaid(text: string, people: TabletPerson[]): TabletPerson | null {
    const exact = namedIn(text, people);
    if (exact) return exact;
    const said = words(text);
    if (people.some((p) => words(p.first_name).every((w) => said.includes(w)))) return null;
    const rest = `${said.join(' ')} `.replace(AROUND, '').trim().replace(AROUND, '').trim();
    // "Yes I can" is not Ken.
    if (!rest || rest.split(' ').length > 3 || /\bi\b/.test(rest)) return null;
    const found = people.filter((p) => sound(p.first_name).length > 1 && sound(p.first_name) === sound(rest));
    return found.length === 1 ? found[0] : null;
}

/** "What are Joan's pills" becomes "what are my pills", the way that person would have said it. */
export function asTheirOwn(text: string, person: TabletPerson): string {
    const name = person.first_name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (!name) return text;
    return text
        .replace(new RegExp(`\\b(has|have) ${name}\\b`, 'gi'), 'have I').replace(new RegExp(`\\b(does|do|did) ${name}\\b`, 'gi'), (_, verb: string) => (/did/i.test(verb) ? 'did I' : 'do I'))
        .replace(new RegExp(`\\b${name}['’]?s (?=[a-z])`, 'gi'), 'my ').replace(new RegExp(`^${name} (took|has taken|had|has had|did) `, 'i'), 'I took ')
        .replace(new RegExp(`[, ]*\\b(for|this is|it is|it's|i am|i'm)? ?${name}\\b[, ]*`, 'gi'), ' ').replace(/\s+/g, ' ').trim();
}

export type Scope = 'home' | 'each' | 'one';
const EACH_INTENTS = new Set(['medications', 'tomorrow', 'visitors', 'appointments']);
const HOME_INTENTS = new Set(['datetime', 'weather', 'contacts', 'privacy', 'scam', 'help']);
/**
 * home: the same for both, such as the shopping list. each: a question, answered for
 * both by name. one: something is written or sent, so it must be known for whom.
 */
export function scopeOf(text: string, intent: string | null, forDoctor: boolean): Scope {
    if (forDoctor) return 'one';
    const command = parseCommand(text);
    switch (command?.kind) {
        case 'tick': case 'tell': return 'one';
        case 'taken': case 'today': case 'left': case 'notes': case 'medicine': case 'list': case 'allergies': return 'each';
        case undefined: return intent && EACH_INTENTS.has(intent) ? 'each' : !intent || HOME_INTENTS.has(intent) ? 'home' : 'one';
        default: return 'home';
    }
}
