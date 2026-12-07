import { describe, it, expect } from 'vitest';
import { sameContactPerson } from '../../server/src/lib/normalize';

/**
 * With "Show members in Contacts", a member the family already entered by hand
 * is not listed twice (routes/contacts.ts): the hand-made entry stays.
 */

const contact = (fields: Partial<{ name: string; email: string | null; phone: string | null; phone2: string | null }>) =>
    ({ name: 'Dr Martin', email: null, phone: null, phone2: null, ...fields });
const member = (fields: Partial<{ name: string; email: string | null; phone: string | null }>) =>
    ({ name: 'Paul Dupont', email: 'paul@example.test', phone: null, ...fields });

describe('sameContactPerson', () => {
    it('reconnait le meme nom, casse et espaces mis a part', () => {
        expect(sameContactPerson(contact({ name: '  paul   DUPONT ' }), member({}))).toBe(true);
    });

    it('reconnait le meme e-mail', () => {
        expect(sameContactPerson(contact({ name: 'Paul (fils)', email: ' Paul@Example.test ' }), member({}))).toBe(true);
    });

    it('reconnait le meme telephone, indicatif ou non, sur le premier ou le second numero', () => {
        const m = member({ phone: '+33 6 12 34 56 78' });
        expect(sameContactPerson(contact({ name: 'Paul (fils)', phone: '06 12 34 56 78' }), m)).toBe(true);
        expect(sameContactPerson(contact({ name: 'Paul (fils)', phone: '04 78 00 00 00', phone2: '06.12.34.56.78' }), m)).toBe(true);
    });

    it('ne confond pas deux personnes differentes', () => {
        expect(sameContactPerson(contact({ phone: '04 78 56 78 90' }), member({ phone: '06 12 34 56 78' }))).toBe(false);
        // Ni e-mail ni telephone des deux cotes : seul le nom compte.
        expect(sameContactPerson(contact({}), member({ email: null }))).toBe(false);
        // Un numero trop court ne suffit pas.
        expect(sameContactPerson(contact({ phone: '15' }), member({ phone: '15' }))).toBe(false);
    });
});
