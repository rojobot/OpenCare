import { yesOrNo } from './dayBook';

/** What the resident says to "Did you take your pills?". English, like the ears. */
export type DoseAnswer = 'yes' | 'no' | 'unsure' | null;

const UNSURE = /\b(don't|do not|can't|cannot|not|didn't) (really )?(know|remember|sure|certain)\b|\b(maybe|perhaps|might have|may have|i think|think so|i guess|i forget|not sure|no idea)\b/;
const NOT_YET = /\b(no|nope|not|never|haven't|didn't|don't|won't|can't|later|in a (minute|moment|while|bit)|soon|forgot|wait|cancel|stop)\b/;
/** "I did", or that the pills were taken. Not "I have a headache" or "I took a fall". */
const TOOK = /^((yes|yeah|yep|no|nope) )?i (just |already )?(did|have)( already| yes| thanks| thank you)?$|\b(took|taken|had) ((them|it|those|mine|all)\b|(my|the|all my) ([a-z]+ )?(pills?|tablets?|medicines?|medications?|meds)\b)|\balready (took|taken)$|^((yes|yeah) )?(all |already )?(done|taken)$/;
/** Part of a dose, a question, or a plan: none of them says that the pills were taken. */
const DOUBT = /\b(but|half|some|only|except|one|if|or|should|did you|have you|will|going to|gonna|yesterday|what|which|who|when|why|he|she|they)\b/;

/**
 * Only a short and clear yes ticks off a dose. "I don't remember" is its own answer:
 * it must never sound like "take them now".
 */
export function doseAnswer(text: string): DoseAnswer {
    const said = text.toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^((hey|ok|okay) )?rex /, '');
    if (UNSURE.test(said)) return 'unsure';
    const took = TOOK.test(said.replace(/\b(have|had|did)( not|n't)\b.*/, '').trim());
    if (NOT_YET.test(said)) return /^(no|nope)\b/.test(said) && took ? null : 'no';
    if (DOUBT.test(said) || said.split(' ').length > 9) return null;
    return took || yesOrNo(said) === 'yes' ? 'yes' : null;
}
