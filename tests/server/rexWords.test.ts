import { describe, it, expect } from 'vitest';
import { answerOf, bestMatch, checkReply, isEmergency, parseCommand, saysWhy } from '../../server/src/lib/rexWords';
import { cleanReason } from '../../server/src/lib/helpSignal';
import { pillGroups } from '../../server/src/lib/rex';
import type { TodayIntake } from '../../server/src/lib/todaySnapshot';

describe('a call for help', () => {
    it('is heard in many words', () => {
        for (const said of ['Help', 'help me', 'Rex, help me', "I've fallen", 'I have fallen', 'i fell in the kitchen', 'I just fell', "I can't breathe", 'I cannot get up', 'I have a pain in my chest',
            'chest pain', 'I need help', 'Please help me', 'call an ambulance', 'call nine one one', "Tell Anna I've fallen", "I'm bleeding", 'help me with the list I have fallen']) {
            expect(isEmergency(said), said).toBe(true);
        }
    });
    it('is not heard in ordinary talk', () => {
        for (const said of ['I fell asleep', 'I have fallen asleep in the chair', 'Can you help me with the shopping list', 'Thanks for your help', 'What day is it?', 'Leaves have fallen', 'Yes', '']) {
            expect(isEmergency(said), said).toBe(false);
        }
    });
});

describe('yes and no', () => {
    it('takes only a clear yes', () => {
        for (const said of ['Yes', 'yes please', 'Yeah', 'yep', 'Please do', 'go ahead', "that's right", 'Yes Rex', 'Rex, yes']) expect(answerOf(said), said).toBe('yes');
        for (const said of ['No', 'no thank you', 'yes no', "don't", 'not yet', 'cancel', 'stop', 'wait', 'never mind']) expect(answerOf(said), said).toBe('no');
        for (const said of ['', 'maybe', 'I think so', 'yes but later', 'yes if you want', 'OK', 'what?', 'the weather yes', 'yes and then we went to the shop and bought bread']) expect(answerOf(said), said).toBe('unclear');
    });
});

describe('commands', () => {
    const kind = (text: string) => parseCommand(text)?.kind ?? null;
    it('knows what was asked', () => {
        expect(parseCommand('Rex, I took my morning pills')).toMatchObject({ kind: 'tick', pills: true, period: 'morning' });
        expect(parseCommand("I've had my lunch")).toMatchObject({ kind: 'tick', pills: false, what: 'lunch' });
        expect(parseCommand('Have I taken my pills?')).toEqual({ kind: 'taken', period: null });
        expect(parseCommand('did i take my evening pills')).toEqual({ kind: 'taken', period: 'evening' });
        expect(parseCommand('Add milk and some eggs to my shopping list')).toEqual({ kind: 'add', items: ['milk', 'eggs'] });
        // As the tablet's recogniser really wrote them.
        expect(parseCommand('at orange is to the shopping list')).toEqual({ kind: 'add', items: ['oranges'] });
        expect([kind('and do that'), kind('what is left to day')]).toEqual(['undo', 'left']);
        expect(parseCommand('We need bread')).toEqual({ kind: 'add', items: ['bread'] });
        expect(parseCommand('take the milk off the list')).toEqual({ kind: 'remove', item: 'milk' });
        expect(parseCommand("Tell Sarah I'm feeling tired.")).toEqual({ kind: 'tell', who: 'sarah', words: "I'm feeling tired" });
        expect(parseCommand('let my family know that i am home')).toEqual({ kind: 'tell', who: 'family', words: 'I am home' });
        expect(parseCommand('send a message to Tom saying thank you for lunch')).toEqual({ kind: 'tell', who: 'tom', words: 'Thank you for lunch' });
        expect(parseCommand('Rex, call Tom please')).toEqual({ kind: 'call', who: 'tom' });
        expect(parseCommand('call my doctor')).toEqual({ kind: 'call', who: 'doctor' });
        expect(parseCommand('What is my evening tablet for?')).toEqual({ kind: 'medicine', name: 'evening tablet' });
        expect(parseCommand('when are the bin days')).toEqual({ kind: 'list', name: 'bin days' });
        expect([kind("what's left today"), kind("What's on today?"), kind("what's for dinner"), kind('what is on the shopping list'), kind('Am I allergic to anything?'), kind('read my notes'), kind('undo'), kind("I'm OK"), kind('Rex'), kind('are you a real person'), kind('what can you do'), kind('thank you')])
            .toEqual(['left', 'today', 'dinner', 'shopping', 'allergies', 'notes', 'undo', 'fine', 'hello', 'who', 'can', 'thanks']);
    });
    it('leaves everything else alone', () => {
        for (const said of ['', 'What day is it?', 'Who is coming tomorrow?', 'What pills do I take now?', "I haven't taken my pills", "I didn't take my pills", 'Tell me a story', 'tell me about the war', 'I need my glasses', 'call me later', 'they took my pills', 'the weather is nice']) {
            expect(kind(said), said).toBeNull();
        }
    });
});

describe('bestMatch', () => {
    const names = ['Tom Smith', 'Sarah Smith', 'Dr. Example'];
    it('takes the best one, and asks when two are as good', () => {
        expect(bestMatch('tom', names, (n) => n)).toBe('Tom Smith');
        expect(bestMatch('sarah smith', names, (n) => n)).toBe('Sarah Smith');
        expect(bestMatch('smith', names, (n) => n)).toBe('several');
        expect(bestMatch('john', names, (n) => n)).toBeNull();
        expect(bestMatch('bins', ['Bin days', 'How to use the oven'], (n) => n)).toBe('Bin days');
    });
});

describe('checking what the AI wrote', () => {
    it('blocks advice, money, promises and made-up numbers', () => {
        for (const bad of ['You should take another pill.', 'Take two more tablets.', 'You can skip your evening dose.', 'Please buy a gift card.', 'Help is on the way.', 'I am a nurse.', 'Tom comes at 4.']) expect(checkReply(bad, 'Tom 12:00'), bad).toBeNull();
    });
    it('lets kind, true words through, three sentences at most', () => {
        expect(checkReply('Tom comes at 12:00. How nice!', 'Tom 12:00')).toBe('Tom comes at 12:00. How nice!');
        expect(checkReply('One. Two. Three. Four.', '')).toBe('One. Two. Three.');
    });
});

describe('pillGroups', () => {
    const dose = (time: string, status: string, confirmed: string | null = null) => ({ id: time, due_at: `2026-12-23T${time}:00`, status, confirmed_at: confirmed }) as unknown as TodayIntake;
    it('keeps the limits of the screen', () => {
        const at = (time: string, now: string, status = 'pending') => pillGroups([dose(time, status)], new Date(`2026-12-23T${now}:00`))[0].state;
        expect([at('08:00', '07:29'), at('08:00', '07:30'), at('08:00', '12:00'), at('08:00', '12:01'), at('08:00', '09:00', 'missed'), at('08:00', '09:00', 'taken')]).toEqual(['early', 'due', 'due', 'missed', 'missed', 'done']);
    });
});

describe('what is wrong', () => {
    it('is asked only when the call did not say it', () => {
        for (const said of ['Help', 'Rex, help me', 'I need help please', 'emergency', 'call an ambulance', 'call nine one one']) expect(saysWhy(said), said).toBe(false);
        for (const said of ["I've fallen", 'help me I have fallen', 'I have chest pain', "I can't breathe"]) expect(saysWhy(said), said).toBe(true);
    });
    it('is kept in the words of the resident', () => {
        expect(cleanReason('  I   fell ')).toBe('I fell');
        expect(cleanReason('rex i have fallen')).toBe('i have fallen');
        expect(cleanReason('x'.repeat(400))).toHaveLength(300);
        for (const bad of [undefined, 5, '', ' . ', 'a']) expect(cleanReason(bad)).toBeNull();
    });
});
