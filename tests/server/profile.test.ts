import { describe, it, expect } from 'vitest';
import { profileUpdate, canEditMemberProfile } from '../../server/src/lib/profile';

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

    it('garde un telephone nettoye, l efface avec null ou "", refuse le reste', () => {
        expect(profileUpdate({ phone: ' 06 12 34 56 78 ' }, 'fr')).toEqual({ fields: ['phone = $1'], values: ['06 12 34 56 78'] });
        expect(profileUpdate({ phone: null }, 'fr')).toEqual({ fields: ['phone = $1'], values: [null] });
        expect(profileUpdate({ phone: '  ' }, 'fr')).toEqual({ fields: ['phone = $1'], values: [null] });
        expect(profileUpdate({ phone: '1'.repeat(31) }, 'fr')).toEqual({ error: 'Invalid phone' });
        expect(profileUpdate({ phone: '06\n12' }, 'fr')).toEqual({ error: 'Invalid phone' });
    });

    it('laisse la personne seule choisir de partager son telephone', () => {
        expect(profileUpdate({ share_phone: true }, 'fr', true)).toEqual({ fields: ['share_phone = $1'], values: [true] });
        expect(profileUpdate({ phone: '06', share_phone: false }, 'fr', true)).toEqual({ fields: ['phone = $1', 'share_phone = $2'], values: ['06', false] });
        // Un administrateur (self faux) peut saisir le numero, pas le rendre visible.
        expect(profileUpdate({ share_phone: true }, 'fr')).toEqual({ error: 'No changes provided' });
        expect(profileUpdate({ phone: '06', share_phone: true }, 'fr')).toEqual({ fields: ['phone = $1'], values: ['06'] });
        expect(profileUpdate({ share_phone: 'yes' }, 'fr', true)).toEqual({ error: 'No changes provided' });
    });

    it('ignore les autres champs et refuse une requete sans changement', () => {
        expect(profileUpdate({ email: 'x@example.com', role: 'admin' }, 'fr')).toEqual({ error: 'No changes provided' });
        expect(profileUpdate(undefined, 'fr')).toEqual({ error: 'No changes provided' });
    });
});

/**
 * Le nom et la photo valent pour tous les cercles de la personne : seul un
 * admin de chacun d'eux peut les changer.
 */
describe('canEditMemberProfile', () => {
    const m = (user_id: string, circle_id: string, role = 'family') => ({ user_id, circle_id, role });

    it('autorise l admin du seul cercle de la personne', () => {
        expect(canEditMemberProfile([m('admin', 'A', 'admin'), m('aide', 'A')], 'admin', 'aide')).toBe(true);
    });

    it('refuse l admin d un seul des cercles de la personne', () => {
        const memberships = [m('admin', 'A', 'admin'), m('aide', 'A'), m('aide', 'B'), m('other', 'B', 'admin')];
        expect(canEditMemberProfile(memberships, 'admin', 'aide')).toBe(false);
    });

    it('refuse un simple membre de l autre cercle', () => {
        const memberships = [m('admin', 'A', 'admin'), m('aide', 'A'), m('aide', 'B'), m('admin', 'B')];
        expect(canEditMemberProfile(memberships, 'admin', 'aide')).toBe(false);
    });

    it('autorise l admin de tous les cercles de la personne', () => {
        const memberships = [m('admin', 'A', 'admin'), m('aide', 'A'), m('aide', 'B'), m('admin', 'B', 'admin')];
        expect(canEditMemberProfile(memberships, 'admin', 'aide')).toBe(true);
    });

    it('ne passe pas par cette route pour son propre profil', () => {
        expect(canEditMemberProfile([m('admin', 'A', 'admin')], 'admin', 'admin')).toBe(false);
    });
});
