import { normalizeText } from './companionAnswers';

/**
 * What a sentence said to Rex asks for. Fixed rules, no AI: an action is only ever
 * proposed from here, and carried out by lib/rex after a clear yes.
 *
 * The sentences are English, because the tablet's own speech recognition is
 * (client/src/lib/ears). The answers follow the language of the screen.
 */
export type Period = 'morning' | 'midday' | 'evening' | 'bedtime';
export type RexCommand =
    | { kind: 'tick'; pills: boolean; period: Period | null; what: string }
    | { kind: 'taken'; period: Period | null }
    | { kind: 'left' | 'today' | 'dinner' | 'undo' | 'shopping' | 'notes' | 'allergies' | 'fine' | 'who' | 'can' | 'hello' | 'thanks' }
    | { kind: 'add'; items: string[] }
    | { kind: 'remove'; item: string }
    | { kind: 'tell'; who: string; words: string }
    | { kind: 'call'; who: string }
    | { kind: 'list'; name: string }
    | { kind: 'medicine'; name: string };

/** Lower case, no accents, no punctuation. */
const letters = (text: string): string => normalizeText(text).replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\bto day\b/g, 'today');
/** ... and without "Rex" or "please" around it. */
export const plain = (text: string): string => letters(text)
    .replace(/^((hey|ok|okay|hello|hi) )?rex\b ?/, '').replace(/^(please|can you|could you|would you)( please)? /, '').replace(/ please$/, '').trim();

const HELP_WITH = /\bhelp( me)? (with|find|finding|to|add|remember|understand|choose|read|call|phone)\b/;
const EMERGENCY = new RegExp([
    '^help( help)*$', '\\bhelp me\\b', '\\bi need (some )?help\\b', '\\bsend help\\b', '^emergency$', '\\b(it s|this is) an emergency\\b',
    '\\bi (have |ve |just |have just |ve just )?(fallen|fell)\\b(?! asleep)', '\\bi (ve |have )?had a fall\\b', '\\bcan(not| t| not) (get up|breathe)\\b', '\\bi m (lying )?on the floor\\b',
    '\\bchest pains?\\b', '\\bpain in (my|the) chest\\b', '\\bmy chest (hurts|is hurting)\\b', '\\bheart attack\\b', '\\b(having|had) a stroke\\b',
    '\\bi (m|am) bleeding\\b', '\\bambulance\\b', '\\b(call|phone|ring|dial) (911|nine one one|112|999)\\b',
].join('|'));
/** Words that must reach the family at once. Better one alarm too many than one missed. */
export function isEmergency(text: string): boolean {
    const said = plain(text);
    // "Help me with the shopping list" is not a call for help, unless the rest of it is.
    return EMERGENCY.test(HELP_WITH.test(said) ? said.replace(HELP_WITH, ' ') : said);
}

/** "I've fallen" says what is wrong. "Help me" does not. */
export const saysWhy = (text: string): boolean => !/^((please|rex|hey|now) )*(help( help)*|help me|i need (some )?help|send help|emergency|(it s|this is) an emergency|(call|phone|ring|dial|get)( me)? (911|nine one one|112|999|an ambulance|the ambulance)|ambulance)( (please|now|rex))*$/.test(plain(text));

export type Answer = 'yes' | 'no' | 'unclear';
const YES = /^(yes|yeah|yep|yup|please do|go ahead|that s right|that is right|correct|do it|sure)\b/;
const NOT = /\b(no|nope|not|don t|do not|cancel|stop|never mind|nevermind|wait|leave it)\b/;
const UNSURE = /\b(but|maybe|later|think|guess|perhaps|what|which|who|if|or)\b/;
/** Only a clear, short yes counts. Everything else leaves things as they are. */
export function answerOf(text: string): Answer {
    const said = letters(text).replace(/^((hey|ok|okay) )?rex /, '').replace(/ rex$/, '');
    if (NOT.test(said)) return 'no';
    return YES.test(said) && !UNSURE.test(said) && said.split(' ').length <= 6 ? 'yes' : 'unclear';
}

const PILLS = /\b(pills?|tablets?|medicines?|medications?|meds|capsules?)\b/;
const periodOf = (said: string): Period | null =>
    /\b(morning|breakfast)\b/.test(said) ? 'morning' : /\b(midday|noon|lunch|lunchtime|afternoon)\b/.test(said) ? 'midday'
        : /\b(evening|dinner|supper)\b/.test(said) ? 'evening' : /\b(bed ?time|night|tonight)\b/.test(said) ? 'bedtime' : null;
const thing = (text: string): string => text.replace(/^(all )?(of )?(my|the|some|a|an|more|your) /, '').trim();
const NOT_SHOPPING = /\b(help|you|to|doctor|bathroom|toilet|rest)\b/;

/** null: not a command. It is then a question for lib/companionAnswers, or a conversation. */
export function parseCommand(text: string): RexCommand | null {
    const said = plain(text);
    if (!said) return /\brex\b/.test(letters(text)) ? { kind: 'hello' } : null;
    let m: RegExpExecArray | null;

    if (/^(what (else )?can you do|what can i (ask|say)|how can you help)/.test(said) || HELP_WITH.test(said)) return { kind: 'can' };
    if (/^(who are you|what are you|what( i)?s your name|are you (a |really a )?(real|human|person|robot|computer|machine)( person)?)$/.test(said)) return { kind: 'who' };
    if (/^(hello|hi|hey|good (morning|afternoon|evening|night))( rex)?$/.test(said)) return { kind: 'hello' };
    if (/^(thank you|thanks)( very much| a lot| so much)?( rex)?$/.test(said)) return { kind: 'thanks' };
    if (/^(i m|i am) (ok|okay|fine|all right|alright)( now)?$/.test(said)) return { kind: 'fine' };

    if ((m = /^(?:add|put|write|at|ad|had|and) (.+?) (?:to|on|onto) (?:(?:the|my|our) )?(?:shopping |grocery )?list$/.exec(said))
        || (m = /^(?:we need|we are out of|we re out of|i m out of|i need (?=some|more))(?: some| more| any)? (.+)$/.exec(said))) {
        // The tablet writes "add oranges" as "at orange is" now and then. Rex says what he added, and it can be undone.
        const items = m[1].split(' and ').map((item) => thing(item).replace(/ is$/, 's')).filter((item) => item && item.length <= 60).slice(0, 5);
        if (items.length && !NOT_SHOPPING.test(m[1])) return { kind: 'add', items };
    }
    if ((m = /^(?:take|remove|cross|delete) (.+?) (?:off|from|out of) (?:(?:the|my|our) )?(?:shopping |grocery )?list$/.exec(said))) return { kind: 'remove', item: thing(m[1]) };
    if (/^((undo|and do|on do|undue)( that| it)?|take (it|that) off( again)?|i didn t mean that)$/.test(said)) return { kind: 'undo' };
    if (/\b(shopping|grocery) list\b/.test(said)) return { kind: 'shopping' };

    // "Have I taken my pills?" before "I took my pills".
    if (/^(have i|did i)\b/.test(said) && PILLS.test(said)) return { kind: 'taken', period: periodOf(said) };
    if ((m = /^i(?: ve| have)?(?: just| already)? (?:took|taken|had|have had|done|did|finished|eaten|ate) (.+)$/.exec(said))
        || (m = /^(?:mark|tick)(?: off)? (.+?)(?: as)?(?: done| off| taken)?$/.exec(said))) {
        return { kind: 'tick', pills: PILLS.test(m[1]), period: periodOf(said), what: thing(m[1].replace(/ (today|now|already)$/, '')) };
    }
    if (/^(what s left|what is left|what do i (still )?have (left )?to do|what else (do i have|is there)( to do)?|what s next|what is next|what do i do next)/.test(said)) return { kind: 'left' };
    if (/^(what s|what is|what do i have|what have i got|is there anything|anything|tell me what s)( planned| happening| going)?( on)?( for)? today$/.test(said)) return { kind: 'today' };
    if (/\b(dinner|supper)\b/.test(said) && /^what/.test(said)) return { kind: 'dinner' };

    if (/\ballerg(y|ies|ic)\b/.test(said)) return { kind: 'allergies' };
    if ((m = /^(?:what is|what s|what are|how do i take|when do i take|tell me about) (.+?)(?: for)?$/.exec(said)) && PILLS.test(m[1])) return { kind: 'medicine', name: thing(m[1]) };

    if (/^(read|what are|what s in|what is in|do i have|have i got|any)( me)?( my| the| any)? (notes?|messages?)( again| today)?$/.test(said)) return { kind: 'notes' };
    if ((m = /^(?:read|show|open)(?: me)?(?: my| the)? (.+?)(?: list)?$/.exec(said))
        || (m = /^(?:when is|when are|when s|how do i use|how do i work)(?: my| the)? (.+)$/.exec(said))) return { kind: 'list', name: m[1] };

    if ((m = /^send a message to (?:my )?(\S+)(?: saying| that says| to say)? (.+)$/.exec(said)) || (m = /^send (?:my )?(\S+) a message(?: saying| that says| to say)? (.+)$/.exec(said))
        || (m = /^(?:tell|let|message|text) (?!me\b|us\b|a\b|the\b)(?:my )?(\S+)(?: know)?(?: that)? (.+)$/.exec(said))) {
        return { kind: 'tell', who: m[1], words: ownWords(text, m[2]) };
    }
    if ((m = /^(?:call|phone|ring|dial|i want to (?:call|phone)|i d like to (?:call|phone)) (?!me\b)(?:my |the |a )?([a-z .-]+?)(?: now| for me)?$/.exec(said)) && m[1] !== 'family') return { kind: 'call', who: m[1] };
    return null;
}

/** The person's own words, with their apostrophes and capitals, for a message somebody will read. */
function ownWords(text: string, tail: string): string {
    const words = text.trim().replace(/[.!?]+$/, '').split(/\s+/);
    const from = words.findIndex((_, i) => letters(words.slice(i).join(' ')).replace(/ please$/, '') === tail);
    const own = (from >= 0 ? words.slice(from).join(' ') : tail).replace(/\bi\b/g, 'I');
    return own.charAt(0).toUpperCase() + own.slice(1);
}

const stem = (word: string): string => (word.length > 3 ? word.replace(/(ies|es|s)$/, '') : word);
const EMPTY_WORDS = /^(the|my|of|and|to|for|on|list|pills?|tablets?|medicines?|medications?)$/;
/** Matched on whole words, best match first. An even match is 'several': Rex then asks instead of guessing. */
export function bestMatch<T>(said: string, choices: T[], name: (choice: T) => string): T | 'several' | null {
    const wordsOf = (text: string) => plain(text).split(/[ -]+/).filter((w) => w && !EMPTY_WORDS.test(w)).map(stem);
    const heard = new Set(wordsOf(said));
    const scored = choices.map((choice) => ({ choice, score: new Set(wordsOf(name(choice)).filter((w) => heard.has(w))).size }))
        .filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    if (!scored.length) return null;
    return scored[1]?.score === scored[0].score ? 'several' : scored[0].choice;
}

/**
 * Checks what the AI wrote before it is shown or spoken. The prompt forbids these things
 * too; this does not depend on the AI obeying. Returns the reply, shortened, or null.
 */
const BANNED = /\b(you should (take|stop|increase|decrease|skip)|(take|skip|double|increase|decrease|reduce|stop taking|stop) (your|the|an?|another|one|two|more|less|extra)\b[^.]{0,30}\b(dose|doses|pills?|tablets?|medicines?|medications?|insulin)|gift cards?|wire transfer|(card|account|pin|social insurance) number|your (password|pin)|bank details|help is (on the way|coming)|i am (a )?(human|real person|doctor|nurse))\b/i;
export function checkReply(reply: string, known: string): string | null {
    if (BANNED.test(reply)) return null;
    // A time, dose or number that is not in the facts was made up.
    const facts = new Set((known.match(/\d+/g) ?? []).map(Number));
    if ((reply.match(/\d+/g) ?? []).some((n) => !facts.has(Number(n)))) return null;
    const sentences = (reply.match(/[^.!?]+[.!?]*/g) ?? []).map((s) => s.trim()).filter(Boolean);
    return sentences.slice(0, 3).join(' ') || null;
}
