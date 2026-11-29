import { describe, it, expect } from 'vitest';
import { profileUpdate } from '../../server/src/lib/profile';

/**
 * Memes regles pour la personne (PUT /api/auth/profile) et pour un
 * administrateur du cercle (PUT /api/circles/:id/members/:id/profile).
 */

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('profileUpdate', () => {
    it('garde le nom nettoye et la photo', () => {
        expect(profileUpdate({ name: '  Jeanne ', avatar_url: PNG }, 'fr')).toEqual({
            fields: ['name = $1', 'avatar_url = $2'],
            values: ['Jeanne', PNG],
        });
    });

    it('retire la photo avec null', () => {
        expect(profileUpdate({ avatar_url: null }, 'fr')).toEqual({ fields: ['avatar_url = $1'], values: [null] });
    });

    it('refuse un nom vide ou trop long', () => {
        expect(profileUpdate({ name: '   ' }, 'fr')).toEqual({ error: 'Invalid name' });
        expect(profileUpdate({ name: 'a'.repeat(256) }, 'fr')).toEqual({ error: 'Invalid name' });
    });

    it('refuse une photo qui n\'est pas une image matricielle, ou trop lourde', () => {
        expect(profileUpdate({ avatar_url: 'data:image/svg+xml;base64,PHN2Zz4=' }, 'fr')).toEqual({ error: 'Invalid image format' });
        expect(profileUpdate({ avatar_url: 'javascript:alert(1)' }, 'fr')).toEqual({ error: 'Invalid image format' });
        expect(profileUpdate({ avatar_url: PNG + 'A'.repeat(1_500_000) }, 'en')).toEqual({ error: 'Image too large' });
    });

    it('ignore les autres champs et refuse une requete sans changement', () => {
        expect(profileUpdate({ email: 'x@example.com', role: 'admin' }, 'fr')).toEqual({ error: 'No changes provided' });
        expect(profileUpdate(undefined, 'fr')).toEqual({ error: 'No changes provided' });
    });
});
