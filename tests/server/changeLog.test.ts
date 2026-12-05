import { describe, it, expect } from 'vitest';
import { describeEventEdit } from '../../server/src/routes/events';
import { editAction } from '../../server/src/lib/changeLog';

/**
 * Chaque modification laisse une ligne au journal, signee par son auteur. Un
 * enregistrement sans changement ne doit pas en laisser, une bascule (fait,
 * achete) doit se lire comme telle, et un rendez-vous deplace doit garder son
 * ancienne heure.
 */

const event = (overrides: Record<string, unknown> = {}) => ({
    id: 'e1',
    title: 'Kine',
    description: null,
    category: 'medical',
    start_time: '2026-12-05T10:00:00',
    end_time: null,
    location: null,
    rrule: null,
    member_ids: ['m1'],
    notes: null,
    reminder_30min: false,
    ...overrides,
});

describe('describeEventEdit', () => {
    it('ignore un enregistrement sans changement visible', () => {
        expect(describeEventEdit(event(), event({ member_ids: ['m1'] }))).toBeNull();
        expect(describeEventEdit(event(), event({ reminder_30min: true }))).toBeNull();
    });

    it('signale une modification avec le titre courant', () => {
        expect(describeEventEdit(event(), event({ title: 'Kine Dupont', location: 'Cabinet' }))).toEqual({
            action: 'updated',
            title: 'Kine Dupont',
            start_time: '2026-12-05T10:00:00',
        });
        expect(describeEventEdit(event(), event({ member_ids: ['m1', 'm2'] }))?.action).toBe('updated');
    });

    it('garde l ancienne heure d un rendez-vous deplace', () => {
        expect(describeEventEdit(event(), event({ start_time: '2026-12-06T14:30:00' }))).toEqual({
            action: 'moved',
            title: 'Kine',
            start_time: '2026-12-06T14:30:00',
            previous_start_time: '2026-12-05T10:00:00',
        });
    });

    it('lit aussi les dates renvoyees comme objets Date', () => {
        const edit = describeEventEdit(event({ start_time: new Date('2026-12-05T10:00:00') }), event({ start_time: new Date('2026-12-06T09:00:00') }));
        expect(edit?.previous_start_time).toBe('2026-12-05T10:00:00');
    });
});

describe('editAction', () => {
    const item = (overrides: Record<string, unknown> = {}) => ({ name: 'Lait', quantity: '2.00', is_checked: false, assigned_to: ['a'], ...overrides });
    const fields = ['name', 'quantity', 'assigned_to'];
    const checked = { field: 'is_checked', on: 'checked', off: 'unchecked' };

    it('ne journalise rien quand rien de visible ne change', () => {
        expect(editAction(item(), item({ assigned_to: ['a'] }), fields, checked)).toBeNull();
        expect(editAction(item(), item({ updated_at: 'plus tard' }), fields)).toBeNull();
    });

    it('lit une bascule dans les deux sens, avant les autres champs', () => {
        expect(editAction(item(), item({ is_checked: true, name: 'Lait entier' }), fields, checked)).toBe('checked');
        expect(editAction(item({ is_checked: true }), item(), fields, checked)).toBe('unchecked');
    });

    it('signale une modification, tableaux compris', () => {
        expect(editAction(item(), item({ quantity: '3.00' }), fields, checked)).toBe('updated');
        expect(editAction(item(), item({ assigned_to: ['a', 'b'] }), fields)).toBe('updated');
        expect(editAction(item({ name: null }), item({ name: undefined }), fields)).toBeNull();
    });
});
