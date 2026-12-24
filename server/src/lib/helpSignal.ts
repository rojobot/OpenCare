import { query } from '../db';
import type { KioskSender } from '../middleware/kioskDevice';
import { broadcastToCircle } from './broadcaster';
import { createHelpRequest, loadRules, resolveTargets } from './escalation';
import { pick, pickLang, type Lang } from './i18n';
import { createNotification } from './notifications';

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
interface HelpInput { circleId: string; source: string; sender: KioskSender; lang: Lang; how: HelpHow; reason?: string | null }

/** A neighbour learns that help is needed, not what for: as in the journal. */
const mayKnow = (member: Member): boolean => member.role !== 'neighbor';

/** Writes it down and tells the family at once. Returns the journal entry. */
export async function sendHelp({ circleId, source, sender, lang, how, reason = null }: HelpInput) {
    const [name, targets] = await Promise.all([nameOf(circleId), toTell(circleId)]);
    const heard = how !== 'button';
    const saved = await query(
        `INSERT INTO journal_entries (circle_id, author_name, type, content, data) VALUES ($1, $2, 'incident', $3, $4) RETURNING *`,
        [circleId, name, reason ? `${entryText(lang, how)}. ${reasonLine(lang, reason, heard)}` : entryText(lang, how),
            JSON.stringify({ source, kind: 'help', told: targets.map((m) => m.name), ...(reason ? { reason } : {}), ...(heard ? { how } : {}), ...sender })]
    );
    const entry = saved.rows[0];
    await createHelpRequest(circleId, entry.id, source);
    await Promise.all(targets.map((member) => {
        const to = pickLang(member.language);
        return createNotification({
            userId: member.user_id, circleId, type: 'kiosk_help', relatedId: entry.id, url: '/', tag: 'kiosk_help',
            title: pick(to, { fr: `${name} demande de l'aide`, en: `${name} is asking for help`, es: `${name} pide ayuda`, de: `${name} bittet um Hilfe` }),
            message: reason && mayKnow(member) ? `${alertText(to, name, how)} ${reasonLine(to, reason, heard)}` : alertText(to, name, how),
        });
    }));
    await broadcastToCircle(circleId, { type: 'update', entity: 'help_requests', action: 'created' });
    return entry;
}

const RECENT = "INTERVAL '1 hour'";
export interface HelpStatus { told: string[]; reason: string | null; seen_by: string | null }
/** How the last call for help stands: who was told, what is wrong, and who said they are on it. null without a recent call. */
export async function helpStatus(circleId: string): Promise<(HelpStatus & { entry_id: string | null }) | null> {
    const { rows } = await query(
        `SELECT h.journal_entry_id, h.acknowledged_at, j.data, u.name AS seen_by FROM help_requests h
         LEFT JOIN journal_entries j ON j.id = h.journal_entry_id LEFT JOIN users u ON u.id = h.acknowledged_by
         WHERE h.circle_id = $1 AND h.created_at > CURRENT_TIMESTAMP::timestamp - ${RECENT} ORDER BY h.created_at DESC LIMIT 1`, [circleId]);
    const row = rows[0];
    if (!row) return null;
    return { entry_id: row.journal_entry_id, told: Array.isArray(row.data?.told) ? row.data.told : [], reason: row.data?.reason ?? null, seen_by: row.acknowledged_at ? row.seen_by ?? '' : null };
}

/** The answer to "What is wrong?". The call itself went out before the question, and never waits for this. */
export async function addReason(circleId: string, reason: string, voice: boolean, lang: Lang): Promise<boolean> {
    const last = await helpStatus(circleId);
    if (!last?.entry_id) return false;
    // The tablet sends it again when it did not hear back: told once is enough.
    if (last.reason === reason) return true;
    const [name, targets] = await Promise.all([nameOf(circleId), toTell(circleId)]);
    await query(`UPDATE journal_entries SET content = content || $2, data = data || $3::jsonb WHERE id = $1`,
        [last.entry_id, `. ${reasonLine(lang, reason, voice)}`, JSON.stringify({ reason })]);
    await Promise.all(targets.filter(mayKnow).map((member) => {
        const to = pickLang(member.language);
        return createNotification({
            userId: member.user_id, circleId, type: 'kiosk_help', relatedId: last.entry_id ?? undefined, url: '/', tag: 'kiosk_help_reason',
            title: pick(to, { fr: `${name} a dit ce qui ne va pas`, en: `${name} said what is wrong`, es: `${name} ha dicho qué ocurre`, de: `${name} hat gesagt, was los ist` }),
            message: reasonLine(to, reason, voice),
        });
    }));
    await broadcastToCircle(circleId, { type: 'update', entity: 'help_requests', action: 'updated' });
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'updated' });
    return true;
}

/** "I'm OK" after a call for help. It never takes the first alert back: the family still check. */
export async function sendSafe(circleId: string, source: string, sender: KioskSender, lang: Lang): Promise<boolean> {
    const recent = await query(`SELECT 1 FROM help_requests WHERE circle_id = $1 AND created_at > CURRENT_TIMESTAMP::timestamp - INTERVAL '1 hour' LIMIT 1`, [circleId]);
    if (!recent.rows[0]) return false;
    const name = await nameOf(circleId);
    await query(`INSERT INTO journal_entries (circle_id, author_name, type, content, data) VALUES ($1, $2, 'mood', $3, $4)`, [
        circleId, name, pick(lang, { fr: "Dit aller bien, après l'appel à l'aide", en: 'Said they are OK, after the call for help', es: 'Dice que está bien, después de pedir ayuda', de: 'Sagt, es geht gut, nach dem Hilferuf' }),
        JSON.stringify({ source, kind: 'safe', ...sender }),
    ]);
    await Promise.all((await everyone(circleId)).map((member) => {
        const to = pickLang(member.language);
        return createNotification({
            userId: member.user_id, circleId, type: 'kiosk_help', url: '/', tag: 'kiosk_help',
            title: pick(to, { fr: `${name} dit aller bien`, en: `${name} says they are OK`, es: `${name} dice que está bien`, de: `${name} sagt, es geht gut` }),
            message: pick(to, { fr: 'Prenez quand même des nouvelles.', en: 'Please still check in.', es: 'Pregunte de todos modos cómo está.', de: 'Bitte fragen Sie trotzdem nach.' }),
        });
    }));
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    return true;
}
