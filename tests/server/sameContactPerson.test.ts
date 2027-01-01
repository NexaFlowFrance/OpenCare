import { describe, it, expect } from 'vitest';
import { sameContactPerson } from '../../server/src/lib/normalize';

/**
 * With "Show members in Contacts", a member the family already entered by hand
 * is not listed twice (routes/contacts.ts): the hand-made entry stays.
 */

const contact = (fields: Partial<{ name: string; email: string | null }>) => ({ name: 'Dr Martin', email: null, ...fields });
const member = (fields: Partial<{ name: string; email: string | null }>) => ({ name: 'Paul Dupont', email: 'paul@example.test', ...fields });

describe('sameContactPerson', () => {
    it('reconnait le meme nom, casse et espaces mis a part', () => {
        expect(sameContactPerson(contact({ name: '  paul   DUPONT ' }), member({}))).toBe(true);
    });

    it('reconnait le meme e-mail', () => {
        expect(sameContactPerson(contact({ name: 'Paul (fils)', email: ' Paul@Example.test ' }), member({}))).toBe(true);
    });

    it('ne confond pas deux personnes differentes', () => {
        expect(sameContactPerson(contact({}), member({}))).toBe(false);
        // Ni l'un ni l'autre n'a d'e-mail : seul le nom compte.
        expect(sameContactPerson(contact({}), member({ email: null }))).toBe(false);
    });

    it('ne se fie jamais au telephone : un fixe partage ne cache pas le membre', () => {
        const spouse = { ...contact({ name: 'Jeanne Dupont' }), phone: '04 78 00 00 00', phone2: null };
        const husband = { ...member({}), phone: '04 78 00 00 00' };
        expect(sameContactPerson(spouse, husband)).toBe(false);
    });

    it('ne confond pas deux fiches dont le nom ou l e-mail est vide ou compose d espaces', () => {
        expect(sameContactPerson(contact({ email: null }), member({ email: '   ' }))).toBe(false);
        expect(sameContactPerson(contact({ name: '   ', email: null }), member({ name: '', email: null }))).toBe(false);
    });
});
