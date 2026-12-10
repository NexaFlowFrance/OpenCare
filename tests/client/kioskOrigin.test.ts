import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import { kioskOriginLabel } from '../../client/src/lib/kioskOrigin';

/**
 * Un nom tape ou choisi sur le kiosk n'est pas un compte : le journal le dit,
 * pour qu'une visite "Marie Dupont" ne se lise pas comme Marie elle-meme.
 */

const fakeT = ((key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key)) as unknown as TFunction;

describe('kioskOriginLabel', () => {
    it("ne marque pas l'entree d'un membre", () => {
        expect(kioskOriginLabel(fakeT, null)).toBeNull();
        expect(kioskOriginLabel(fakeT, { source: 'caregiver' })).toBeNull();
        expect(kioskOriginLabel(fakeT, { source: 'tasks', entered_by: { name: 'Ned' } })).toBeNull();
    });

    it('marque une visite declaree sur un ecran appaire', () => {
        expect(kioskOriginLabel(fakeT, { source: 'kiosk_visitor', entered_by: null })).toBe('common:kioskOrigin.atKiosk');
        // anciennes prises confirmees au kiosk, sans expediteur enregistre
        expect(kioskOriginLabel(fakeT, { source: 'kiosk' })).toBe('common:kioskOrigin.atKiosk');
    });

    it('nomme le compte qui a ouvert le kiosk', () => {
        expect(kioskOriginLabel(fakeT, { source: 'phone', entered_by: { name: ' Ned ' } })).toBe('common:kioskOrigin.fromAccount:Ned');
    });
});
