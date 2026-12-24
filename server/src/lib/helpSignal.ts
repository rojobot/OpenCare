import crypto from 'crypto';
import { query } from '../db';
import type { KioskSender } from '../middleware/kioskDevice';
import { broadcastToCircle } from './broadcaster';
import { createHelpRequest, loadRules, resolveTargets } from './escalation';
import { pick, pickLang, type Lang } from './i18n';
import { createNotification } from './notifications';
import { eitherName } from './tabletPeople';

/** The resident asks for help: with the red button, by voice, or by calling out at night. One path for all three. */
export type HelpHow = 'button' | 'voice' | 'night';
export const helpHow = (value: unknown): HelpHow => (value === 'voice' || value === 'night' ? value : 'button');

const entryText = (lang: Lang, how: HelpHow): string => (how === 'button'
    ? pick(lang, { fr: "J'ai besoin d'aide (signal envoyé depuis le kiosk)", en: 'I need help (signal sent from the kiosk)', es: 'Necesito ayuda (señal enviada desde el modo Kiosco)', de: 'Ich brauche Hilfe (vom Kiosk gemeldet)' })
    : how === 'voice'
        ? pick(lang, { fr: "A demandé de l'aide à voix haute", en: 'Asked for help out loud', es: 'Ha pedido ayuda en voz alta', de: 'Hat laut um Hilfe gebeten' })
        : pick(lang, { fr: "A demandé de l'aide à voix haute pendant la nuit", en: 'Called out for help at night', es: 'Ha pedido ayuda en voz alta por la noche', de: 'Hat in der Nacht um Hilfe gerufen' }));

const alertText = (lang: Lang, name: string, how: HelpHow): string => (how === 'button'
    ? pick(lang, {
        fr: `${name} a appuyé sur le bouton d'aide du kiosk. Pensez à prendre des nouvelles tout de suite.`, en: `${name} pressed the help button on the kiosk. Please check in right away.`,
        es: `${name} ha pulsado el botón de ayuda del modo Kiosco. Pregunte enseguida cómo se encuentra.`, de: `${name} hat am Kiosk auf «Ich brauche Hilfe» getippt. Bitte erkundigen Sie sich sofort, wie es der Person geht.`,
    })
    : pick(lang, {
        fr: `La tablette a entendu un appel à l'aide${how === 'night' ? ' pendant la nuit' : ''}. Appelez tout de suite. Elle a pu mal entendre.`,
        en: `The tablet heard a call for help${how === 'night' ? ' at night' : ''}. Please call right away. It may have misheard.`,
        es: `La tableta ha oído una petición de ayuda${how === 'night' ? ' por la noche' : ''}. Llame enseguida. Puede haber oído mal.`,
        de: `Das Tablet hat einen Hilferuf gehört${how === 'night' ? ' (in der Nacht)' : ''}. Bitte rufen Sie sofort an. Es kann sich verhört haben.`,
    }));

const nameOf = async (circleId: string): Promise<string> =>
    (await query('SELECT first_name FROM care_recipients WHERE circle_id = $1', [circleId])).rows[0]?.first_name?.trim() || 'Kiosk';
interface Member { user_id: string; name: string; role: string; language: string | null }
const everyone = async (circleId: string): Promise<Member[]> =>
    (await query('SELECT m.user_id, m.role, u.name, u.language FROM circle_members m JOIN users u ON u.id = m.user_id WHERE m.circle_id = $1', [circleId])).rows;

// Escalation rules (lib/escalation): the primary caregivers first (admins by default),
// the backup caregivers later if nobody takes charge. Without rules, every member is told.
async function toTell(circleId: string): Promise<Member[]> {
    const [rules, members] = await Promise.all([loadRules(circleId), everyone(circleId)]);
    if (!rules.enabled) return members;
    const chosen = new Set((await resolveTargets(circleId, rules.primary_member_ids, ['admin'])).map((x) => x.user_id));
    return members.filter((m) => chosen.has(m.user_id));
}

const MAX_REASON = 300;
/** What is wrong, in the resident's words. null when nothing was really said. */
export function cleanReason(value: unknown): string | null {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().replace(/^((hey|ok|okay) )?rex,? /i, '').slice(0, MAX_REASON) : '';
    return /\p{L}{2}/u.test(text) ? text : null;
}
const reasonLine = (lang: Lang, reason: string, voice: boolean): string => (voice
    ? pick(lang, { fr: `La tablette a entendu : « ${reason} ». Elle a pu mal entendre.`, en: `The tablet heard: "${reason}". It may have misheard.`, es: `La tableta ha oído: «${reason}». Puede haber oído mal.`, de: `Das Tablet hat gehört: «${reason}». Es kann sich verhört haben.` })
    : pick(lang, { fr: `Ce qui ne va pas : « ${reason} ».`, en: `What is wrong: "${reason}".`, es: `Qué ocurre: «${reason}».`, de: `Was los ist: «${reason}».` }));

/** `reason`: already said in the call itself, as in "I've fallen". */
interface HelpInput {
    /** Whose call it is. Both people of a shared tablet, while nobody has said which of them. */
    circles: string[];
    source: string; sender: KioskSender; lang: Lang; how: HelpHow; reason?: string | null;
    /** The tablet's own name, as the family gave it: "Bathroom". */
    place?: string | null;
}
/** Two tablets in one home hear the same shout. */
const SAME_SHOUT = "INTERVAL '20 seconds'";
const placeLine = (lang: Lang, place: string): string => pick(lang, { fr: `Tablette : ${place}.`, en: `Tablet: ${place}.`, es: `Tableta: ${place}.`, de: `Tablet: ${place}.` });
/** Everybody once, with a circle they belong to: a couple's family is usually the same people. */
const once = async (circles: string[], load: (circleId: string) => Promise<Member[]>): Promise<(Member & { circleId: string })[]> => {
    const all = (await Promise.all(circles.map(async (circleId) => (await load(circleId)).map((m) => ({ ...m, circleId }))))).flat();
    return all.filter((m, i) => all.findIndex((x) => x.user_id === m.user_id) === i);
};

/** A neighbour learns that help is needed, not what for: as in the journal. */
const mayKnow = (member: Member): boolean => member.role !== 'neighbor';

/** Writes it down and tells the family at once. Returns the journal entry. */
export async function sendHelp({ circles, source, sender, lang, how, reason = null, place = null }: HelpInput) {
    const heard = how !== 'button';
    if (heard && sender.device_id) {
        const same = await query(
            `SELECT j.* FROM help_requests h JOIN journal_entries j ON j.id = h.journal_entry_id
             WHERE h.circle_id = ANY($1::uuid[]) AND h.created_at > CURRENT_TIMESTAMP::timestamp - ${SAME_SHOUT}
               AND j.data->>'how' IS NOT NULL AND j.data->>'device_id' IS DISTINCT FROM $2 ORDER BY (h.circle_id = ($1::uuid[])[1]) DESC, h.created_at DESC LIMIT 1`, [circles, sender.device_id]);
        if (same.rows[0]) return same.rows[0];
    }
    const [names, targets] = await Promise.all([Promise.all(circles.map(nameOf)), once(circles, toTell)]);
    const call = circles.length > 1 ? { call_id: crypto.randomUUID() } : {};
    const entries: { id: string; data: { told?: string[] } }[] = [];
    for (const circleId of circles) {
        const saved = await query(
            `INSERT INTO journal_entries (circle_id, author_name, type, content, data) VALUES ($1, $2, 'incident', $3, $4) RETURNING *`,
            [circleId, eitherName(names, lang).slice(0, 100), [`${entryText(lang, how)}${reason || place ? '.' : ''}`, reason && reasonLine(lang, reason, heard), place && placeLine(lang, place)].filter(Boolean).join(' '),
                JSON.stringify({ source, kind: 'help', told: targets.map((m) => m.name), ...call, ...(reason ? { reason } : {}), ...(heard ? { how } : {}), ...(place ? { place } : {}), ...sender })]
        );
        entries.push(saved.rows[0]);
        await createHelpRequest(circleId, saved.rows[0].id, source);
    }
    await Promise.all(targets.map((member) => {
        const to = pickLang(member.language), name = eitherName(names, to);
        return createNotification({
            userId: member.user_id, circleId: member.circleId, type: 'kiosk_help', relatedId: entries[circles.indexOf(member.circleId)].id, url: '/', tag: 'kiosk_help',
            title: pick(to, { fr: `${name} demande de l'aide`, en: `${name} is asking for help`, es: `${name} pide ayuda`, de: `${name} bittet um Hilfe` }),
            message: [alertText(to, name, how), reason && mayKnow(member) && reasonLine(to, reason, heard), place && placeLine(to, place)].filter(Boolean).join(' '),
        });
    }));
    for (const circleId of circles) await broadcastToCircle(circleId, { type: 'update', entity: 'help_requests', action: 'created' });
    return entries[0];
}

const RECENT = "INTERVAL '1 hour'";
export interface HelpStatus { told: string[]; reason: string | null; seen_by: string | null; /** Who needs help, once somebody has said so on a shared tablet. */ who: string | null }
/** How the last call for help stands: who was told, what is wrong, and who said they are on it. null without a recent call. */
export async function helpStatus(circles: string[]): Promise<(HelpStatus & { entry_id: string | null; call_id: string | null; circle_id: string }) | null> {
    const { rows } = await query(
        `SELECT h.circle_id, h.journal_entry_id, h.acknowledged_at, j.data, u.name AS seen_by, (SELECT first_name FROM care_recipients r WHERE r.circle_id = h.circle_id) AS first_name FROM help_requests h
         LEFT JOIN journal_entries j ON j.id = h.journal_entry_id LEFT JOIN users u ON u.id = h.acknowledged_by
         WHERE h.circle_id = ANY($1::uuid[]) AND h.created_at > CURRENT_TIMESTAMP::timestamp - ${RECENT} ORDER BY h.created_at DESC LIMIT 1`, [circles]);
    const row = rows[0];
    if (!row) return null;
    return {
        circle_id: row.circle_id, entry_id: row.journal_entry_id, call_id: row.data?.call_id ?? null, told: Array.isArray(row.data?.told) ? row.data.told : [],
        reason: row.data?.reason ?? null, 
        // A call for one of the two, by name, stands in that circle alone.
        who: row.data?.who ?? (circles.length > 1 && !row.data?.call_id ? row.first_name : null), seen_by: row.acknowledged_at ? row.seen_by ?? '' : null,
    };
}

/** Adds a line to the call, in every circle it stands in, and tells the same people. */
async function addToCall(circles: string[], last: NonNullable<Awaited<ReturnType<typeof helpStatus>>>, lang: Lang, data: Record<string, string>,
    line: (to: Lang) => string, title: (to: Lang, name: string) => string, only: (member: Member) => boolean, tag: string): Promise<void> {
    const { rows } = await query(
        `UPDATE journal_entries SET content = RTRIM(content, '. ') || $3, data = data || $4::jsonb
         WHERE circle_id = ANY($1::uuid[]) AND (id = $2 OR ($5::text IS NOT NULL AND data->>'call_id' = $5)) RETURNING id, circle_id`,
        [circles, last.entry_id, `. ${line(lang)}`, JSON.stringify(data), last.call_id]);
    const entries = rows as { id: string; circle_id: string }[];
    const own = circles.filter((id) => entries.some((e) => e.circle_id === id));
    const names = last.who ? [last.who] : await Promise.all(own.map(nameOf));
    await Promise.all((await once(own, toTell)).filter(only).map((member) => {
        const to = pickLang(member.language);
        return createNotification({
            userId: member.user_id, circleId: member.circleId, type: 'kiosk_help', relatedId: entries.find((e) => e.circle_id === member.circleId)?.id, url: '/', tag,
            title: title(to, eitherName(names, to)), message: line(to),
        });
    }));
    for (const circleId of own) {
        await broadcastToCircle(circleId, { type: 'update', entity: 'help_requests', action: 'updated' });
        await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'updated' });
    }
}

/** The answer to "What is wrong?". The call itself went out before the question, and never waits for this. */
export async function addReason(circles: string[], reason: string, voice: boolean, lang: Lang): Promise<boolean> {
    const last = await helpStatus(circles);
    if (!last?.entry_id) return false;
    // The tablet sends it again when it did not hear back: told once is enough.
    if (last.reason === reason) return true;
    await addToCall(circles, last, lang, { reason }, (to) => reasonLine(to, reason, voice),
        (to, name) => pick(to, { fr: `${name} a dit ce qui ne va pas`, en: `${name} said what is wrong`, es: `${name} ha dicho qué ocurre`, de: `${name} hat gesagt, was los ist` }), mayKnow, 'kiosk_help_reason');
    return true;
}

/** The answer to "Who needs help?" on a shared tablet. `person`: that person's circle. */
export async function addWho(circles: string[], person: string, lang: Lang): Promise<string | null> {
    const last = await helpStatus(circles);
    if (!last?.entry_id) return null;
    const who = await nameOf(person);
    if (last.who === who) return who;
    const line = (to: Lang): string => pick(to, { fr: `C'est ${who} qui a besoin d'aide.`, en: `It is ${who} who needs help.`, es: `Es ${who} quien necesita ayuda.`, de: `${who} braucht Hilfe.` });
    await addToCall(circles, { ...last, who }, lang, { who }, line, (to) => pick(to, { fr: `Aide pour ${who}`, en: `Help for ${who}`, es: `Ayuda para ${who}`, de: `Hilfe für ${who}` }), () => true, 'kiosk_help_who');
    return who;
}

/** "I'm OK" after a call for help. It never takes the first alert back: the family still check. */
export async function sendSafe(people: string[], source: string, sender: KioskSender, lang: Lang): Promise<boolean> {
    const last = await helpStatus(people);
    if (!last) return false;
    const circles = last.call_id ? people : [last.circle_id];
    const names = last.who ? [last.who] : await Promise.all(circles.map(nameOf));
    for (const circleId of circles) {
        await query(`INSERT INTO journal_entries (circle_id, author_name, type, content, data) VALUES ($1, $2, 'mood', $3, $4)`, [
            circleId, eitherName(names, lang).slice(0, 100), pick(lang, { fr: "Dit aller bien, après l'appel à l'aide", en: 'Said they are OK, after the call for help', es: 'Dice que está bien, después de pedir ayuda', de: 'Sagt, es geht gut, nach dem Hilferuf' }),
            JSON.stringify({ source, kind: 'safe', ...sender }),
        ]);
    }
    await Promise.all((await once(circles, everyone)).map((member) => {
        const to = pickLang(member.language), name = eitherName(names, to);
        return createNotification({
            userId: member.user_id, circleId: member.circleId, type: 'kiosk_help', url: '/', tag: 'kiosk_help',
            title: pick(to, { fr: `${name} dit aller bien`, en: `${name} says they are OK`, es: `${name} dice que está bien`, de: `${name} sagt, es geht gut` }),
            message: pick(to, { fr: 'Prenez quand même des nouvelles.', en: 'Please still check in.', es: 'Pregunte de todos modos cómo está.', de: 'Bitte fragen Sie trotzdem nach.' }),
        });
    }));
    for (const circleId of circles) await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    return true;
}
