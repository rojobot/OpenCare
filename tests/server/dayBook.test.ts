import { describe, it, expect } from 'vitest';
import { dayBookSettings, daysOfStock, parseTimeOfDay, routineForDay, splitAllergies, type RoutineRow } from '../../server/src/lib/dayBook';

const now = new Date('2026-12-23T10:00:00'); // a Wednesday
const row = (patch: Partial<RoutineRow>): RoutineRow => ({
    id: 'r', title: 'Walk', frequency: 'Quotidien', due_date: null, time_of_day: null, is_completed: false, completed_at: null, created_at: '2026-12-01T09:00:00', ...patch,
});
const shows = (patch: Partial<RoutineRow>) => routineForDay([row(patch)], now).length === 1;

describe('routineForDay', () => {
    it('shows daily, weekly and dated items on the right days', () => {
        expect(shows({})).toBe(true);
        expect(shows({ due_date: '2026-12-24T00:00:00' })).toBe(false);
        expect(shows({ frequency: 'Hebdomadaire', due_date: '2026-12-16T00:00:00' })).toBe(true);
        expect(shows({ frequency: 'Hebdomadaire', due_date: '2026-12-17T00:00:00' })).toBe(false);
        expect(shows({ frequency: 'Mensuel', due_date: '2026-11-23T00:00:00' })).toBe(true);
        expect(shows({ frequency: 'Une fois', due_date: '2026-12-23T00:00:00' })).toBe(true);
        expect(shows({ frequency: 'Une fois', due_date: '2026-12-22T00:00:00' })).toBe(false);
        expect(shows({ frequency: 'Une fois', is_completed: true, completed_at: '2026-12-22T09:00:00' })).toBe(false);
    });
    it('never carries a tick over from yesterday', () => {
        const [item] = routineForDay([row({ time_of_day: '08:30:00', is_completed: true, completed_at: '2026-12-22T09:00:00' })], now);
        expect(item).toMatchObject({ time: '08:30', done_at: null });
        expect(routineForDay([row({ is_completed: true, completed_at: '2026-12-23T09:00:00' })], now)[0].done_at).toBe('2026-12-23T09:00:00');
    });
});

describe('small rules', () => {
    it('estimates stock in whole days, or says nothing', () => {
        const everyDay = { quantity: '1.00', days_of_week: [1, 2, 3, 4, 5, 6, 7] };
        expect(daysOfStock('9.00', [everyDay])).toBe(9);
        expect(daysOfStock(9, [everyDay, everyDay])).toBe(4);
        expect(daysOfStock(3, [{ quantity: 1, days_of_week: [1] }])).toBe(21);
        expect(daysOfStock(null, [everyDay])).toBeNull();
        expect(daysOfStock(5, [])).toBeNull();
    });
    it('checks times, allergies and settings', () => {
        expect(parseTimeOfDay('08:30')).toBe('08:30');
        expect(parseTimeOfDay('')).toBeNull();
        expect(parseTimeOfDay('25:00')).toBeUndefined();
        expect(splitAllergies('Penicillin, sticking plasters\n')).toEqual(['Penicillin', 'sticking plasters']);
        expect(dayBookSettings({ style: 'x', look: 'paper', theme: 'dark', canCall: 'yes', quietStart: '22:00', quietEnd: 'late', admin: true })).toEqual({ look: 'paper', theme: 'dark', quietStart: '22:00' });
    });
});
