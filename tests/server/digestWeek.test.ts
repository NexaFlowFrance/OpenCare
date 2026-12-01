import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { isDigestWeek } from '../../server/src/lib/digestScheduler';

/**
 * POST /api/digests/generate ne regenere qu'un vrai lundi, jamais une semaine
 * a venir : le reste partirait a l'IA pour une semaine sans donnees.
 */

describe('isDigestWeek', () => {
    // Mardi 1er decembre 2026 : la semaine en cours commence le lundi 30 novembre.
    beforeAll(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 1, 10, 0));
    });
    afterAll(() => {
        vi.useRealTimers();
    });

    it('accepte la semaine en cours et les semaines passees', () => {
        expect(isDigestWeek('2026-11-30')).toBe(true);
        expect(isDigestWeek('2026-11-23')).toBe(true);
        expect(isDigestWeek('2025-12-29')).toBe(true);
    });

    it('refuse une semaine a venir', () => {
        expect(isDigestWeek('2026-12-07')).toBe(false);
    });

    it("refuse un jour qui n'est pas un lundi", () => {
        expect(isDigestWeek('2026-11-24')).toBe(false);
        expect(isDigestWeek('2026-11-29')).toBe(false);
    });

    it('refuse une date impossible ou mal formee', () => {
        expect(isDigestWeek('2026-02-31')).toBe(false);
        expect(isDigestWeek('2026-11-30T00:00')).toBe(false);
        expect(isDigestWeek('30/11/2026')).toBe(false);
        expect(isDigestWeek(20261130)).toBe(false);
        expect(isDigestWeek(null)).toBe(false);
    });
});
