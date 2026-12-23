import { describe, it, expect } from 'vitest';
import { cleanWatch, isAway, missedAt } from '../../server/src/lib/dayWatch';
import { tickedAt } from '../../server/src/lib/dayBook';
import { daysUntil, refillStatus, type RefillFacts } from '../../server/src/lib/refills';
import { cleanPhoto, isReply } from '../../server/src/lib/tabletMessages';
import { answerIntent, detectIntent, hasPaid } from '../../server/src/lib/companionAnswers';

const now = new Date('2026-12-23T10:00:00');

describe('day watch settings', () => {
    it('keeps what is valid, and saves nothing when something is not', () => {
        expect(cleanWatch({ routine_alerts: true, routine_minutes: 45, checkin_time: '09:30:00', away_from: '', other: 1 }))
            .toEqual({ routine_alerts: true, routine_minutes: 45, checkin_time: '09:30', away_from: null });
        for (const bad of [{ checkin: 'yes' }, { routine_minutes: 0 }, { routine_minutes: '60' }, { checkin_time: '25:00' }, { away_to: 'soon' }, { member_ids: 'x' }]) {
            expect(cleanWatch(bad)).toBeNull();
        }
    });
    it('is silent on every day away, both ends included', () => {
        expect(isAway('2026-12-23', '2026-12-26', '2026-12-23')).toBe(true);
        expect(isAway('2026-12-23', '2026-12-26', '2026-12-26')).toBe(true);
        expect(isAway('2026-12-23', '2026-12-26', '2026-12-27')).toBe(false);
        expect(isAway(null, null, '2026-12-23')).toBe(false);
    });
    it('tells about late evening items before the day ends', () => {
        expect(missedAt('09:00', 60)).toBe(600);
        expect(missedAt('23:30', 60)).toBe(23 * 60 + 55);
    });
});

describe('ticks saved without internet', () => {
    it('keeps the real time of the last day only', () => {
        expect(tickedAt(new Date('2026-12-23T08:05:00').getTime(), now)).toBe('2026-12-23T08:05:00');
        expect(tickedAt(new Date('2026-12-21T08:05:00').getTime(), now)).toBeNull();
        expect(tickedAt(new Date('2026-12-24T08:05:00').getTime(), now)).toBeNull();
        expect(tickedAt('2026-12-23', now)).toBeNull();
    });
});

describe('refillStatus', () => {
    const facts = (patch: Partial<RefillFacts>): RefillFacts => ({ refills_left: null, prescription_ends: null, days_left: null, low: false, ...patch });
    it('takes the first that applies, and claims nothing it does not know', () => {
        expect(refillStatus(facts({}), now)).toBeNull();
        expect(refillStatus(facts({ refills_left: 0, days_left: 60 }), now)).toBe('no_refills');
        expect(refillStatus(facts({ refills_left: 2, prescription_ends: '2027-01-22' }), now)).toBe('ending');
        expect(refillStatus(facts({ refills_left: 2, prescription_ends: '2027-01-23' }), now)).toBe('enough');
        expect(refillStatus(facts({ days_left: 7 }), now)).toBe('refill_soon');
        expect(refillStatus(facts({ days_left: 8 }), now)).toBe('enough');
        expect(refillStatus(facts({ days_left: 40, low: true }), now)).toBe('refill_soon');
    });
    it('counts days across a year end', () => {
        expect(daysUntil('2027-01-01', now)).toBe(9);
        expect(daysUntil('2026-12-22', now)).toBe(-1);
    });
});

describe('family messages', () => {
    it('takes small pictures only', () => {
        expect(cleanPhoto(undefined)).toBeNull();
        expect(cleanPhoto('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        expect(cleanPhoto('data:text/html;base64,AAAA')).toBeUndefined();
        expect(cleanPhoto('https://example.com/a.png')).toBeUndefined();
        expect(cleanPhoto(`data:image/png;base64,${'A'.repeat(2_200_000)}`)).toBeUndefined();
        expect([isReply('thanks'), isReply('drop table')]).toEqual([true, false]);
    });
});

describe('scam help', () => {
    it.each(['A man called and wants my bank details', 'The doctor asked for my credit card number', 'They want me to buy gift cards', "On me demande mon mot de passe", 'Quelqu’un veut que je fasse un virement'])('%s', (text) => {
        expect(detectIntent(text)).toBe('scam');
    });
    it('does not mistake everyday questions for a scam', () => {
        expect(detectIntent('When is my doctor appointment?')).toBe('appointments');
        expect(detectIntent('What should I take?')).toBe('medications');
        expect(detectIntent('I need help')).toBe('help');
    });
    it('knows when money has already gone', () => {
        expect(hasPaid('I already sent them the gift cards')).toBe(true);
        expect(hasPaid("J'ai déjà payé")).toBe(true);
        expect(hasPaid('They want my bank details')).toBe(false);
        expect(answerIntent('scam', {} as never, 'en')).toMatch(/don't pay/);
    });
});
