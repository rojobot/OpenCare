import crypto from 'crypto';
import { getClient, query } from '../db';
import type { KioskSender } from '../middleware/kioskDevice';
import { broadcastToCircle } from './broadcaster';
import { formatClockIn } from './clock';
import { loadDayBook, ROUTINE_CATEGORY } from './dayBook';
import { getPublicSettings } from './circleSettings';
import { cleanReason, sendHelp, sendSafe } from './helpSignal';
import { applyIntakeStatus, DUE_NOW_BEFORE_MS, fetchIntakeForUpdate, MISSED_AFTER_MS } from './intakes';
import { pick, pickLang, type Lang, type TextLang } from './i18n';
import { createNotification } from './notifications';
import { answerOf, bestMatch, isEmergency, parseCommand, plain, saysWhy, type Period, type RexCommand } from './rexWords';
import type { TodayIntake, TodaySnapshot } from './todaySnapshot';

/**
 * Rex's actions. Anything with an effect outside the tablet is read back and waits
 * for a clear yes; silence, "maybe" or another question cancels it. The two exceptions
 * are the shopping list, which can be undone, and a call for help, which never waits.
 * The AI (routes/companion) can only talk: it has no way to reach this file.
 */
export interface RexTurn {
    circleId: string;
    /** Everybody a call for help may be for: both people of a shared tablet, unless one was named. */
    helpFor?: string[];
    /** The tablet's name, for a call for help. */
    place?: string | null;
    /** A tablet where visitors look on: no medicines, allergies or lists are read out. */
    hideHealth?: boolean;
    /** Whose screen: a question asked on one tablet is not answered on another. */
    screen: string;
    text: string;
    /** The question this answers, as given to the screen. */
    pending: string | null;
    voice: boolean;
    source: 'kiosk' | 'phone';
    sender: KioskSender;
    lang: Lang;
    now: Date;
    snapshot: TodaySnapshot;
}
export interface RexReply {
    reply: string;
    /** A question waiting for yes or no. */
    pending?: string;
    emergency?: boolean;
    /** The screen shows this person's Call button: a touch starts the call, never Rex. */
    call?: { id: string; name: string; phone: string };
}

const PENDING_MS = 45_000;
const UNDO_MS = 30_000;
const MESSAGES_A_DAY = 10;
const MAX_WORDS = 300;
interface Pending { id: string; until: number; run: () => Promise<RexReply> }
const waiting = new Map<string, Pending>();
const lastAdded = new Map<string, { ids: string[]; until: number }>();

type Texts = Record<TextLang, string>;
type Say = (texts: Texts) => string;

const periodAt = (hour: number): Period => (hour >= 4 && hour < 11 ? 'morning' : hour >= 11 && hour < 16 ? 'midday' : hour >= 16 && hour < 20 ? 'evening' : 'bedtime');
const PILL_NAMES: Record<Period, Texts> = {
    morning: { en: 'morning pills', fr: 'les pilules du matin', es: 'las pastillas de la mañana', de: 'die Tabletten am Morgen' },
    midday: { en: 'midday pills', fr: 'les pilules du midi', es: 'las pastillas del mediodía', de: 'die Tabletten am Mittag' },
    evening: { en: 'evening pills', fr: 'les pilules du soir', es: 'las pastillas de la tarde', de: 'die Tabletten am Abend' },
    bedtime: { en: 'bedtime pills', fr: 'les pilules du coucher', es: 'las pastillas de la noche', de: 'die Tabletten zur Nacht' },
};
const CATEGORY_WORDS: Record<string, string> = { doctor: 'doctor', nurse: 'nurse', pharmacy: 'pharmacy pharmacist chemist', aide: 'carer', physio: 'physiotherapist physio' };

interface PillGroup { period: Period; due: Date; intakes: TodayIntake[]; state: 'done' | 'due' | 'early' | 'missed'; doneAt: string | null }
/** The same groups and the same limits as on the screen (client/src/lib/dayBook, buildMyDay). */
export function pillGroups(intakes: TodayIntake[], now: Date): PillGroup[] {
    const times = new Map<string, TodayIntake[]>();
    for (const intake of intakes) times.set(intake.due_at, [...(times.get(intake.due_at) ?? []), intake]);
    return Array.from(times.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([at, group]) => {
        const due = new Date(at);
        const late = now.getTime() - due.getTime();
        const open = group.filter((i) => i.status === 'pending' || i.status === 'missed');
        return {
            period: periodAt(due.getHours()), due, intakes: group,
            state: open.length === 0 ? 'done' : open.some((i) => i.status === 'missed') || late > MISSED_AFTER_MS ? 'missed' : late >= -DUE_NOW_BEFORE_MS ? 'due' : 'early',
            doneAt: open.length === 0 ? group.map((i) => i.confirmed_at).filter((x): x is string => Boolean(x)).sort().pop() ?? null : null,
        };
    });
}

const first = (name: string): string => name.trim().split(/\s+/)[0] || name;
const list = (items: string[], and: string): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`);

/** What Rex does or says for this sentence, or null when it is a question for somebody else. */
export async function rexTurn(turn: RexTurn): Promise<RexReply | null> {
    const { circleId, lang, now, text } = turn;
    const say: Say = (texts) => pick(lang, texts);
    const key = `${circleId}:${turn.screen}`;

    if (isEmergency(text)) {
        waiting.delete(key);
        await sendHelp({ circles: turn.helpFor ?? [circleId], place: turn.place, source: turn.source, sender: turn.sender, lang, how: turn.voice ? 'voice' : 'button', reason: saysWhy(text) ? cleanReason(text) : null });
        return { reply: await emergencyText(circleId, lang), emergency: true };
    }

    const command = parseCommand(text);
    const question = waiting.get(key);
    waiting.delete(key);
    if (question && turn.pending === question.id && question.until > now.getTime()) {
        const answer = answerOf(text);
        if (answer === 'yes') return question.run();
        // Another request takes its place; anything else simply leaves things as they are.
        if (answer === 'no' || !command) return { reply: say({ en: "OK, I won't.", fr: "D'accord, je ne le fais pas.", es: 'De acuerdo, no lo hago.', de: 'In Ordnung, dann nicht.' }) };
    } else if (!command && answerOf(text) !== 'unclear' && plain(text).split(' ').length <= 3) {
        return { reply: say({ en: "I'm not sure what that was for. Please ask me again.", fr: 'Je ne sais pas à quoi vous répondez. Redemandez-moi.', es: 'No sé a qué se refiere. Pregúnteme otra vez.', de: 'Ich weiß nicht, worauf Sie antworten. Fragen Sie mich bitte noch einmal.' }) };
    }
    if (!command) return null;
    if (turn.hideHealth && (command.kind === 'medicine' || command.kind === 'allergies' || command.kind === 'list')) return { reply: healthHidden(lang) };

    const ask = (reply: string, run: () => Promise<RexReply>): RexReply => {
        const id = crypto.randomUUID();
        waiting.set(key, { id, until: now.getTime() + PENDING_MS, run });
        return { reply, pending: id };
    };
    return perform(command, turn, say, ask, key);
}

export const healthHidden = (lang: Lang): string => pick(lang, {
    en: "I don't talk about health on this tablet. Please ask me on another one, or ask your family.", fr: "Je ne parle pas de santé sur cette tablette. Demandez-moi sur une autre, ou demandez à votre famille.",
    es: 'En esta tableta no hablo de salud. Pregúnteme en otra, o pregunte a su familia.', de: 'Auf diesem Tablet spreche ich nicht über Gesundheit. Fragen Sie mich auf einem anderen oder fragen Sie Ihre Familie.',
});

/** Which person a waiting question belongs to, on a tablet with two. */
export const whoseQuestion = (circles: string[], screen: string, pending: string): string | null =>
    circles.find((id) => waiting.get(`${id}:${screen}`)?.id === pending) ?? null;

export async function emergencyText(circleId: string, lang: Lang): Promise<string> {
    const { emergency_numbers: numbers } = await getPublicSettings(circleId);
    // Never "help is coming": nobody has answered yet.
    return numbers
        ? pick(lang, { en: `I'm telling your family now. To get help, call ${numbers}.`, fr: `Je préviens votre famille. Pour avoir de l'aide, appelez le ${numbers}.`, es: `Estoy avisando a su familia. Para pedir ayuda, llame al ${numbers}.`, de: `Ich benachrichtige Ihre Familie. Hilfe bekommen Sie unter ${numbers}.` })
        : pick(lang, { en: "I'm telling your family now. To get help, call the emergency number.", fr: "Je préviens votre famille. Pour avoir de l'aide, appelez le numéro d'urgence.", es: 'Estoy avisando a su familia. Para pedir ayuda, llame al número de emergencias.', de: 'Ich benachrichtige Ihre Familie. Rufen Sie für Hilfe die Notrufnummer an.' });
}

async function perform(command: RexCommand, turn: RexTurn, say: Say, ask: (reply: string, run: () => Promise<RexReply>) => RexReply, key: string): Promise<RexReply | null> {
    const { circleId, lang, now, snapshot, sender, source } = turn;
    const clock = (at: string | Date): string => formatClockIn(lang, typeof at === 'string' ? (at.includes('T') ? at.slice(11, 16) : at) : `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`);
    const and = say({ en: 'and', fr: 'et', es: 'y', de: 'und' });
    const groups = pillGroups(snapshot.intakes_today, now);
    const pillName = (g: PillGroup) => say(PILL_NAMES[g.period]);
    const author = snapshot.recipient?.first_name?.trim() || 'Kiosk';
    const how = turn.voice ? { how: 'voice' as const } : {};
    const log = async (from: 'tasks' | 'shopping' | 'rex', action: string, title: string) => {
        await query(`INSERT INTO journal_entries (circle_id, author_name, type, data) VALUES ($1, $2, 'log', $3::jsonb)`,
            [circleId, author.slice(0, 100), JSON.stringify({ source: from, action, title, sender, ...how })]);
        await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    };

    switch (command.kind) {
        case 'hello': return { reply: say({ en: `Hello ${author}. How can I help?`, fr: `Bonjour ${author}. Que puis-je faire ?`, es: `Hola, ${author}. ¿En qué puedo ayudar?`, de: `Hallo ${author}. Was kann ich tun?` }) };
        case 'thanks': return { reply: say({ en: "You're welcome.", fr: 'Je vous en prie.', es: 'De nada.', de: 'Gern geschehen.' }) };
        case 'who': return { reply: say({ en: "I'm Rex, a computer helper on this tablet. I'm not a person.", fr: "Je suis Rex, un assistant informatique sur cette tablette. Je ne suis pas une personne.", es: 'Soy Rex, un ayudante informático en esta tableta. No soy una persona.', de: 'Ich bin Rex, ein Computerhelfer auf diesem Tablet. Ich bin kein Mensch.' }) };
        case 'can': return { reply: say({
            en: 'You can ask about your day, your pills and who is coming. I can add to the shopping list, or tell your family something.',
            fr: 'Demandez-moi votre journée, vos pilules ou qui vient. Je peux ajouter à la liste de courses ou dire quelque chose à votre famille.',
            es: 'Puede preguntarme por su día, sus pastillas y quién viene. Puedo añadir cosas a la compra o decir algo a su familia.',
            de: 'Fragen Sie nach Ihrem Tag, Ihren Tabletten oder wer kommt. Ich kann etwas auf die Einkaufsliste setzen oder Ihrer Familie etwas sagen.',
        }) };
        case 'fine': {
            const told = await sendSafe(turn.helpFor ?? [circleId], source, sender, lang);
            return { reply: told
                ? say({ en: "I'm glad. I've told your family, and they will still check.", fr: "Tant mieux. Je l'ai dit à votre famille, qui prendra quand même des nouvelles.", es: 'Me alegro. Se lo he dicho a su familia, que preguntará de todos modos.', de: 'Das freut mich. Ich habe es Ihrer Familie gesagt, sie fragt trotzdem nach.' })
                : say({ en: "I'm glad to hear it.", fr: 'Tant mieux.', es: 'Me alegro.', de: 'Das freut mich.' }) };
        }
        case 'taken': {
            const about = command.period ? groups.filter((g) => g.period === command.period) : groups;
            if (!about.length) return { reply: say({ en: 'There are no pills on your list for then.', fr: "Il n'y a pas de pilules prévues à ce moment.", es: 'No hay pastillas en su lista para entonces.', de: 'Dafür stehen keine Tabletten auf Ihrer Liste.' }) };
            const parts = about.map((g) => (g.state === 'done'
                ? say({ en: `Your ${pillName(g)} are ticked${g.doneAt ? `, at ${clock(g.doneAt)}` : ''}.`, fr: `C'est coché pour ${pillName(g)}${g.doneAt ? `, à ${clock(g.doneAt)}` : ''}.`, es: `Está marcado: ${pillName(g)}${g.doneAt ? `, a las ${clock(g.doneAt)}` : ''}.`, de: `Abgehakt: ${pillName(g)}${g.doneAt ? `, um ${clock(g.doneAt)}` : ''}.` })
                : say({ en: `Your ${pillName(g)}, for ${clock(g.due)}, are not ticked.`, fr: `Ce n'est pas coché pour ${pillName(g)}, prévues à ${clock(g.due)}.`, es: `No está marcado: ${pillName(g)}, de las ${clock(g.due)}.`, de: `Nicht abgehakt: ${pillName(g)}, für ${clock(g.due)}.` })));
            return { reply: parts.join(' ') };
        }
        case 'tick': {
            if (!command.pills) {
                const { routine } = await loadDayBook(circleId, now);
                const item = bestMatch(command.what, routine, (r) => r.title);
                if (item === null) return null;
                if (item === 'several') return { reply: say({ en: 'I see more than one of those. Please touch the right one on the Today page.', fr: "J'en vois plusieurs. Touchez la bonne sur la page Aujourd'hui.", es: 'Veo más de una. Toque la correcta en la página Hoy.', de: 'Davon gibt es mehrere. Bitte tippen Sie auf der Seite Heute auf die richtige.' }) };
                if (item.done_at) return { reply: say({ en: `${item.title} is already ticked.`, fr: `C'est déjà coché : ${item.title}.`, es: `Ya está marcado: ${item.title}.`, de: `Schon abgehakt: ${item.title}.` }) };
                return ask(say({ en: `Shall I tick off: ${item.title}?`, fr: `Je coche : ${item.title} ?`, es: `¿Marco: ${item.title}?`, de: `Soll ich abhaken: ${item.title}?` }), async () => {
                    const done = await query(`UPDATE tasks SET is_completed = TRUE, completed_at = CURRENT_TIMESTAMP, completed_by = NULL WHERE id = $1 AND circle_id = $2 AND category = $3 AND NOT is_completed RETURNING id`, [item.id, circleId, ROUTINE_CATEGORY]);
                    if (done.rows[0]) {
                        await broadcastToCircle(circleId, { type: 'update', entity: 'tasks', action: 'updated' });
                        await log('tasks', 'completed', item.title);
                    }
                    return { reply: say({ en: 'Done. It is ticked.', fr: "C'est fait, c'est coché.", es: 'Hecho. Está marcado.', de: 'Erledigt. Es ist abgehakt.' }) };
                });
            }
            const about = command.period ? groups.filter((g) => g.period === command.period) : groups;
            const group = about.find((g) => g.state === 'due') ?? about.find((g) => g.state === 'missed') ?? about.filter((g) => g.state === 'done').pop() ?? about[0];
            if (!group) return { reply: say({ en: "I don't see those on your list. Please ask your family.", fr: 'Je ne les vois pas sur votre liste. Demandez à votre famille.', es: 'No las veo en su lista. Pregunte a su familia.', de: 'Die sehe ich nicht auf Ihrer Liste. Bitte fragen Sie Ihre Familie.' }) };
            if (group.state === 'done') return { reply: say({ en: `Your ${pillName(group)} are already ticked. Please don't take them again.`, fr: `C'est déjà coché pour ${pillName(group)}. Ne les reprenez pas.`, es: `Ya está marcado: ${pillName(group)}. No las tome otra vez.`, de: `Schon abgehakt: ${pillName(group)}. Bitte nicht noch einmal nehmen.` }) };
            if (group.state === 'early') return { reply: say({ en: `Your ${pillName(group)} are for ${clock(group.due)}. If you have taken them already, please tell your family.`, fr: `C'est prévu à ${clock(group.due)} pour ${pillName(group)}. Si vous les avez déjà prises, dites-le à votre famille.`, es: `Son para las ${clock(group.due)}: ${pillName(group)}. Si ya las ha tomado, dígaselo a su familia.`, de: `Das ist für ${clock(group.due)}: ${pillName(group)}. Wenn Sie sie schon genommen haben, sagen Sie es bitte Ihrer Familie.` }) };
            if (group.state === 'missed') return { reply: say({ en: `Your ${pillName(group)} were for ${clock(group.due)}, so I can't tick them now. Please tell your family you took them.`, fr: `C'était prévu à ${clock(group.due)} pour ${pillName(group)}, je ne peux plus cocher. Dites à votre famille que vous les avez prises.`, es: `Eran para las ${clock(group.due)}: ${pillName(group)}. Ya no puedo marcarlo. Diga a su familia que las ha tomado.`, de: `Das war für ${clock(group.due)}: ${pillName(group)}. Ich kann es nicht mehr abhaken. Bitte sagen Sie Ihrer Familie, dass Sie sie genommen haben.` }) };
            const ids = group.intakes.filter((i) => i.status === 'pending').map((i) => i.id);
            return ask(say({ en: `Shall I tick off your ${pillName(group)}, for ${clock(group.due)}?`, fr: `Je coche ${pillName(group)}, prévues à ${clock(group.due)} ?`, es: `¿Marco ${pillName(group)}, de las ${clock(group.due)}?`, de: `Soll ich ${pillName(group)} abhaken, für ${clock(group.due)}?` }), async () => {
                await tickPills(circleId, ids, author, { ...sender, ...how }, source);
                return { reply: say({ en: `Done. Your ${pillName(group)} are ticked.`, fr: `C'est coché pour ${pillName(group)}.`, es: `Hecho. Está marcado: ${pillName(group)}.`, de: `Erledigt. Abgehakt: ${pillName(group)}.` }) };
            });
        }
        case 'left':
        case 'today': {
            const { routine } = await loadDayBook(circleId, now);
            const items = [
                ...groups.filter((g) => g.state === 'due' || g.state === 'early').map((g) => ({ at: g.due.getTime(), text: `${pillName(g)} ${say({ en: 'at', fr: 'à', es: 'a las', de: 'um' })} ${clock(g.due)}` })),
                ...routine.filter((r) => !r.done_at).map((r) => ({ at: r.time ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(r.time.slice(0, 2)), Number(r.time.slice(3, 5))).getTime() : Infinity, text: r.time ? `${r.title} ${say({ en: 'at', fr: 'à', es: 'a las', de: 'um' })} ${clock(r.time)}` : r.title })),
                ...snapshot.events_today.filter((e) => new Date(e.end_time ?? e.start_time) >= now && !/^\s*(note|message|msg|dinner|souper)\s*[:-]/i.test(e.title)).map((e) => ({ at: new Date(e.start_time).getTime(), text: `${e.title} ${say({ en: 'at', fr: 'à', es: 'a las', de: 'um' })} ${clock(e.start_time)}` })),
            ].sort((a, b) => a.at - b.at);
            if (!items.length) return { reply: say({ en: 'You have nothing more to do today.', fr: "Vous n'avez plus rien à faire aujourd'hui.", es: 'No le queda nada por hacer hoy.', de: 'Heute gibt es nichts mehr zu tun.' }) };
            const shown = items.slice(0, 4).map((i) => i.text), more = items.length - shown.length;
            return { reply: `${say({ en: 'Still to come today', fr: "Encore aujourd'hui", es: 'Todavía hoy', de: 'Heute noch' })}: ${list(shown, and)}.${more > 0 ? ` ${say({ en: `And ${more} more, on the Today page.`, fr: `Et ${more} de plus, sur la page Aujourd'hui.`, es: `Y ${more} más, en la página Hoy.`, de: `Und ${more} weitere, auf der Seite Heute.` })}` : ''}` };
        }
        case 'dinner': {
            const meal = snapshot.events_today.map((e) => /^\s*(?:dinner|souper|d[iî]ner)\s*[:\-–]\s*(\S.*)$/i.exec(e.title)?.[1]).find(Boolean);
            return { reply: meal ? say({ en: `Dinner is ${meal}.`, fr: `Au souper : ${meal}.`, es: `Para cenar: ${meal}.`, de: `Zum Abendessen: ${meal}.` }) : say({ en: 'Nobody has written down what is for dinner.', fr: "Personne n'a noté le souper.", es: 'Nadie ha apuntado la cena.', de: 'Niemand hat das Abendessen eingetragen.' }) };
        }
        case 'add': {
            const added: string[] = [], ids: string[] = [], known: string[] = [];
            for (const item of command.items) {
                const name = item.charAt(0).toUpperCase() + item.slice(1);
                const there = await query('SELECT 1 FROM shopping_items WHERE circle_id = $1 AND LOWER(name) = LOWER($2) AND NOT is_checked LIMIT 1', [circleId, name]);
                if (there.rows[0]) { known.push(item); continue; }
                const saved = await query(`INSERT INTO shopping_items (circle_id, name, category, added_by) VALUES ($1, $2, 'other', $3) RETURNING id`, [circleId, name, sender.entered_by?.id ?? null]);
                added.push(item); ids.push(saved.rows[0].id);
                await log('shopping', 'created', name);
            }
            if (ids.length) {
                lastAdded.set(key, { ids, until: now.getTime() + UNDO_MS });
                await broadcastToCircle(circleId, { type: 'update', entity: 'shopping', action: 'created' });
            }
            const parts = [];
            if (added.length) parts.push(say({ en: `I've added ${list(added, and)} to the shopping list.`, fr: `J'ai ajouté à la liste : ${list(added, and)}.`, es: `He añadido a la lista: ${list(added, and)}.`, de: `Auf der Einkaufsliste: ${list(added, and)}.` }));
            if (known.length) parts.push(say({ en: `Already on the list: ${list(known, and)}.`, fr: `Déjà sur la liste : ${list(known, and)}.`, es: `Ya estaba en la lista: ${list(known, and)}.`, de: `Schon auf der Liste: ${list(known, and)}.` }));
            return { reply: parts.join(' ') };
        }
        case 'undo': {
            const last = lastAdded.get(key);
            lastAdded.delete(key);
            if (!last || last.until < now.getTime()) return { reply: say({ en: 'There is nothing to undo.', fr: "Il n'y a rien à annuler.", es: 'No hay nada que deshacer.', de: 'Es gibt nichts rückgängig zu machen.' }) };
            const gone = await query('DELETE FROM shopping_items WHERE id = ANY($1::uuid[]) AND circle_id = $2 RETURNING name', [last.ids, circleId]);
            for (const row of gone.rows as { name: string }[]) await log('shopping', 'deleted', row.name);
            await broadcastToCircle(circleId, { type: 'update', entity: 'shopping', action: 'deleted' });
            return { reply: say({ en: "I've taken that off the list again.", fr: "Je l'ai retiré de la liste.", es: 'Lo he quitado de la lista.', de: 'Ich habe es wieder von der Liste genommen.' }) };
        }
        case 'remove': {
            const { shopping } = await loadDayBook(circleId, now);
            const item = bestMatch(command.item, shopping.filter((i) => !i.is_checked), (i) => i.name as string);
            if (item === null || item === 'several') return { reply: say({ en: "I can't find that on the shopping list.", fr: 'Je ne trouve pas cela sur la liste de courses.', es: 'No encuentro eso en la lista de la compra.', de: 'Das finde ich nicht auf der Einkaufsliste.' }) };
            return ask(say({ en: `Shall I take ${item.name} off the shopping list?`, fr: `Je retire ${item.name} de la liste de courses ?`, es: `¿Quito ${item.name} de la lista de la compra?`, de: `Soll ich ${item.name} von der Einkaufsliste nehmen?` }), async () => {
                await query('DELETE FROM shopping_items WHERE id = $1 AND circle_id = $2', [item.id, circleId]);
                await broadcastToCircle(circleId, { type: 'update', entity: 'shopping', action: 'deleted' });
                await log('shopping', 'deleted', item.name);
                return { reply: say({ en: `${item.name} is off the list.`, fr: `${item.name} n'est plus sur la liste.`, es: `${item.name} ya no está en la lista.`, de: `${item.name} ist von der Liste.` }) };
            });
        }
        case 'shopping': {
            const open = (await loadDayBook(circleId, now)).shopping.filter((i) => !i.is_checked).map((i) => i.name as string);
            return { reply: open.length ? `${say({ en: 'To buy', fr: 'À acheter', es: 'Para comprar', de: 'Zu kaufen' })}: ${list(open.slice(0, 8), and)}.` : say({ en: 'There is nothing on the shopping list.', fr: 'La liste de courses est vide.', es: 'No hay nada en la lista de la compra.', de: 'Auf der Einkaufsliste steht nichts.' }) };
        }
        case 'notes': {
            const { notes } = await loadDayBook(circleId, now);
            return { reply: notes.length ? notes.slice(0, 3).map((n) => `${say({ en: 'From', fr: 'De', es: 'De', de: 'Von' })} ${first(n.author_name)}: ${n.content}`).join(' ') : say({ en: 'There are no notes for you today.', fr: "Il n'y a pas de note pour vous aujourd'hui.", es: 'Hoy no hay notas para usted.', de: 'Heute gibt es keine Notizen für Sie.' }) };
        }
        case 'list': {
            const { lists } = await loadDayBook(circleId, now);
            const typed = lists as { title: string; items: { text: string; detail: string; date: string | null }[] }[];
            const found = bestMatch(command.name, typed, (l) => l.title);
            if (!found || found === 'several') return null;
            const day = (date: string) => new Intl.DateTimeFormat(lang === 'en' ? 'en-CA' : lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${date}T12:00:00`));
            const lines = found.items.slice(0, 4).map((i) => [i.date && day(i.date), i.text, i.detail].filter(Boolean).join(', '));
            return { reply: `${found.title}: ${lines.join('. ')}.${found.items.length > 4 ? ` ${say({ en: 'The rest is in My information.', fr: 'La suite est dans Mes informations.', es: 'El resto está en Mi información.', de: 'Der Rest steht unter Meine Angaben.' })}` : ''}`.replace(/\.\./g, '.') };
        }
        case 'allergies': {
            const { allergies } = await loadDayBook(circleId, now);
            return { reply: allergies.length ? `${say({ en: 'Your family wrote down these allergies', fr: 'Votre famille a noté ces allergies', es: 'Su familia ha apuntado estas alergias', de: 'Ihre Familie hat diese Allergien eingetragen' })}: ${list(allergies, and)}.` : say({ en: 'No allergies are written down. Please check with your family.', fr: "Aucune allergie n'est notée. Vérifiez avec votre famille.", es: 'No hay alergias apuntadas. Consúltelo con su familia.', de: 'Es sind keine Allergien eingetragen. Bitte fragen Sie Ihre Familie.' }) };
        }
        case 'medicine': {
            const { medicines } = await loadDayBook(circleId, now);
            const typed = medicines as { name: string; dosage: string | null; instructions: string | null; schedules: { time: string }[] }[];
            const period = (['morning', 'midday', 'evening', 'bedtime'] as Period[]).find((p) => new RegExp(`\\b${p === 'midday' ? '(midday|noon|lunch|afternoon)' : p === 'bedtime' ? '(bed ?time|night)' : p}\\b`).test(command.name));
            const found = period ? typed.filter((m) => m.schedules.some((s) => periodAt(Number(s.time.slice(0, 2))) === period)) : [bestMatch(command.name, typed, (m) => m.name)].filter((m): m is typeof typed[number] => m !== null && m !== 'several');
            if (!found.length) return null;
            // Exactly the family's words, never a paraphrase, never advice.
            const lines = found.slice(0, 4).map((m) => `${[m.name, m.dosage].filter(Boolean).join(' ')}${m.instructions ? `: ${m.instructions}` : ''}`);
            return { reply: `${say({ en: 'Your family wrote down', fr: 'Votre famille a noté', es: 'Su familia ha apuntado', de: 'Ihre Familie hat eingetragen' })}: ${lines.join('. ')}. ${say({ en: 'Please check with your pharmacist or doctor if you are not sure.', fr: "En cas de doute, demandez à votre pharmacien ou à votre médecin.", es: 'Si tiene dudas, pregunte a su farmacéutico o médico.', de: 'Fragen Sie bei Zweifeln bitte Ihre Apotheke oder Arztpraxis.' })}` };
        }
        case 'call': {
            const people = (await loadDayBook(circleId, now)).people.filter((p) => p.phone);
            const person = bestMatch(command.who, people, (p) => `${p.name} ${CATEGORY_WORDS[p.category] ?? ''}`);
            if (!person || person === 'several') {
                const names = people.slice(0, 4).map((p) => first(p.name));
                return { reply: names.length ? `${say({ en: 'Who would you like to call? I have', fr: 'Qui voulez-vous appeler ? Il y a', es: '¿A quién quiere llamar? Tengo a', de: 'Wen möchten Sie anrufen? Ich habe' })} ${list(names, and)}.` : say({ en: 'I have no phone numbers yet. Your family can add them.', fr: "Je n'ai pas encore de numéro. Votre famille peut en ajouter.", es: 'Aún no tengo números. Su familia puede añadirlos.', de: 'Ich habe noch keine Nummern. Ihre Familie kann sie eintragen.' }) };
            }
            return {
                reply: say({ en: `${person.name}'s number is ${person.phone}.`, fr: `Le numéro de ${person.name} est le ${person.phone}.`, es: `El número de ${person.name} es ${person.phone}.`, de: `Die Nummer von ${person.name} ist ${person.phone}.` }),
                call: { id: person.id, name: person.name, phone: person.phone! },
            };
        }
        case 'tell': {
            const { rows } = await query(`SELECT m.user_id, u.name, u.language FROM circle_members m JOIN users u ON u.id = m.user_id WHERE m.circle_id = $1 AND m.role IN ('admin', 'family') ORDER BY u.name`, [circleId]);
            const family = rows as { user_id: string; name: string; language: string | null }[];
            const all = /^(family|everyone|everybody)$/.test(command.who);
            const person = all ? null : bestMatch(command.who, family, (f) => f.name);
            if (!family.length || (!all && (!person || person === 'several'))) {
                return { reply: `${say({ en: "I can't send a message to them. I can tell", fr: 'Je ne peux pas lui écrire. Je peux prévenir', es: 'No puedo enviarle un mensaje. Puedo avisar a', de: 'Dorthin kann ich nichts schicken. Ich kann es weitersagen an' })} ${list(family.slice(0, 5).map((f) => first(f.name)), say({ en: 'or', fr: 'ou', es: 'o', de: 'oder' })) || say({ en: 'nobody yet', fr: 'personne pour le moment', es: 'nadie todavía', de: 'noch niemanden' })}.` };
            }
            const targets = person && person !== 'several' ? [person] : family;
            const names = list(targets.map((f) => first(f.name)), and);
            const words = command.words.slice(0, MAX_WORDS);
            return ask(say({ en: `Shall I tell ${names}: "${words}"?`, fr: `Je dis à ${names} : « ${words} » ?`, es: `¿Le digo a ${names}: «${words}»?`, de: `Soll ich ${names} sagen: «${words}»?` }), async () => {
                const today = await query(`SELECT COUNT(*)::int AS n FROM journal_entries WHERE circle_id = $1 AND type = 'log' AND data->>'source' = 'rex' AND data->>'action' = 'told' AND created_at::date = CURRENT_DATE`, [circleId]);
                if (today.rows[0].n >= MESSAGES_A_DAY) return { reply: say({ en: "I've sent all the messages I can today. Please phone instead.", fr: "J'ai envoyé tous les messages possibles aujourd'hui. Téléphonez plutôt.", es: 'Hoy ya no puedo enviar más mensajes. Llame por teléfono.', de: 'Heute kann ich keine Nachrichten mehr schicken. Bitte rufen Sie an.' }) };
                for (const target of targets) {
                    await createNotification({
                        userId: target.user_id, circleId, type: 'tablet_reply', url: '/messages', tag: `rex-${crypto.randomUUID()}`, message: words,
                        title: pick(pickLang(target.language), { en: `A message from ${author}`, fr: `Un message de ${author}`, es: `Un mensaje de ${author}`, de: `Eine Nachricht von ${author}` }),
                    });
                }
                // Who was told, not what: the words are between the two of them.
                await log('rex', 'told', names);
                return { reply: say({ en: `I've told ${names}.`, fr: `C'est dit à ${names}.`, es: `Se lo he dicho a ${names}.`, de: `Ich habe es ${names} gesagt.` }) };
            });
        }
    }
}

/** Ticks what is still open and still in time, whatever changed since the question was asked. */
async function tickPills(circleId: string, ids: string[], name: string, sender: KioskSender, source: 'kiosk' | 'phone'): Promise<void> {
    const client = await getClient();
    try {
        await client.query('BEGIN');
        for (const id of ids) {
            const intake = await fetchIntakeForUpdate(client, id, circleId);
            const current = await client.query('SELECT status FROM medication_intakes WHERE id = $1', [id]);
            if (intake && current.rows[0]?.status === 'pending') await applyIntakeStatus(client, intake, 'taken', { name, sender }, source);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
    await broadcastToCircle(circleId, { type: 'update', entity: 'intakes', action: 'updated' });
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'updated' });
}
