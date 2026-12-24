/** What the resident says after a call for help (components/daybook/useHelp). English, like the ears. */
const FINE = /\b(i m|i'm|i am) (ok|okay|fine|all right|alright)\b|\b(cancel|false alarm|mistake)\b/i;
const NOT_FINE = /\b(but|not|fell|fallen|pain|hurts?|breathe|bleeding|dizzy)\b/i;
/** "I'm OK", and nothing in the same breath that says otherwise. */
export const saysOk = (text: string): boolean => FINE.test(text) && !NOT_FINE.test(text);
/** Heard, but no answer to "What is wrong?". */
export const saysNothing = (text: string): boolean =>
    /^((the|a|uh|um|huh|hm+|oh|and|yes|yeah|no|hello|hey|what|please|rex|help|me|i|need) ?)+$/i.test(text.trim());
