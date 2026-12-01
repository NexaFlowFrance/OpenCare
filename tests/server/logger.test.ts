import { describe, it, expect } from 'vitest';
import { maskPathTokens } from '../../server/src/lib/logger';

/**
 * Les liens publics portent leur secret dans le chemin. Qui lit les logs ne
 * doit pas pouvoir ouvrir la fiche urgence, ecrire au journal ou lire l'agenda.
 */

const TOKEN = 'ab'.repeat(32);
const UUID = '3f2b8c1e-9d4a-4e7b-8a6c-1b2d3e4f5a6b';

describe('maskPathTokens', () => {
    it('masque les jetons des routes publiques', () => {
        expect(maskPathTokens(`/api/emergency/public/${TOKEN}`)).toBe('/api/emergency/public/:token');
        expect(maskPathTokens(`/api/journal/link/${TOKEN}/today`)).toBe('/api/journal/link/:token/today');
        expect(maskPathTokens(`/api/calendar/feed/${TOKEN}.ics`)).toBe('/api/calendar/feed/:token.ics');
        expect(maskPathTokens(`/api/auth/reset-password/${TOKEN}`)).toBe('/api/auth/reset-password/:token');
        expect(maskPathTokens(`/api/invites/accept/${TOKEN}`)).toBe('/api/invites/accept/:token');
        expect(maskPathTokens(`/care/${TOKEN}`)).toBe('/care/:token');
    });

    it('masque le jeton du webhook mais garde l identifiant du cercle', () => {
        const webhook = 'cd'.repeat(24);
        expect(maskPathTokens(`/api/presence/webhook/${UUID}/${webhook}`))
            .toBe(`/api/presence/webhook/${UUID}/:token`);
    });

    it('laisse les chemins ordinaires intacts', () => {
        expect(maskPathTokens(`/api/journal/${UUID}`)).toBe(`/api/journal/${UUID}`);
        expect(maskPathTokens('/api/circles')).toBe('/api/circles');
    });
});
