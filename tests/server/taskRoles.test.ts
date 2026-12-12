import { describe, it, expect } from 'vitest';
import { parseTaskRole, taskLogAudience, visibleTaskLogs, visibleTasks, kioskTaskScope, VISITOR_TASK_ROLE } from '../../server/src/lib/taskRoles';
import { legacyRole, type CircleRequest } from '../../server/src/middleware/circle';

/**
 * Taches confiees a un role : ce qu'on accepte du client, et qui voit quoi.
 * Le filtre SQL prend [voit tout, role du membre, id du membre].
 */

const req = (circleRole: CircleRequest['circleRole']) => ({ circleRole, memberId: 'm-1' }) as CircleRequest;

describe('parseTaskRole', () => {
    it('accepte les roles de tache et retire le role avec null ou vide', () => {
        expect(parseTaskRole('nurse')).toBe('nurse');
        expect(parseTaskRole('helper')).toBe('helper');
        expect(parseTaskRole('physio')).toBe('physio');
        expect(parseTaskRole('family')).toBe('family');
        expect(parseTaskRole(null)).toBeNull();
        expect(parseTaskRole('')).toBeNull();
    });

    it('refuse un role inconnu', () => {
        for (const value of ['admin', 'professional', 'doctor', 42, {}]) {
            expect(() => parseTaskRole(value), String(value)).toThrow('INVALID_ROLE');
        }
    });
});

describe('visibleTasks', () => {
    it('numerote ses parametres a partir de $n', () => {
        expect(visibleTasks(req('admin'), 2).sql).toBe(
            '($2::boolean OR assigned_role IS NULL OR assigned_role = $3 OR assigned_to ? $4)'
        );
    });

    it('admin, famille et lecteur voient tout', () => {
        expect(visibleTasks(req('admin'), 2).params[0]).toBe(true);
        expect(visibleTasks(req('family'), 2).params[0]).toBe(true);
        expect(visibleTasks(req('viewer'), 2).params[0]).toBe(true);
    });

    it('infirmier et aide voient les taches de leur role', () => {
        expect(visibleTasks(req('nurse'), 2).params).toEqual([false, 'nurse', 'm-1']);
        expect(visibleTasks(req('helper'), 2).params).toEqual([false, 'helper', 'm-1']);
    });

    it('le voisin ne voit pas tout et passe un role qui ne peut jamais etre un assigned_role', () => {
        const [seesAll, asRole] = visibleTasks(req('neighbor'), 2).params;
        expect(seesAll).toBe(false);
        expect(() => parseTaskRole(asRole)).toThrow('INVALID_ROLE');
        expect(() => parseTaskRole('viewer')).toThrow('INVALID_ROLE');
    });
});

describe('journal des modifications des taches', () => {
    it('garde sur la ligne a qui la tache de role etait confiee, rien pour une tache ordinaire', () => {
        expect(taskLogAudience({ assigned_role: 'nurse', assigned_to: ['m-1'] })).toEqual({ assigned_role: 'nurse', assigned_to: ['m-1'] });
        expect(taskLogAudience({ assigned_role: 'nurse', assigned_to: null })).toEqual({ assigned_role: 'nurse', assigned_to: [] });
        expect(taskLogAudience({ assigned_role: null, assigned_to: ['m-1'] })).toEqual({});
    });

    it('suit la meme regle que la liste des taches', () => {
        for (const role of ['admin', 'viewer', 'nurse', 'neighbor'] as const) {
            expect(visibleTaskLogs(req(role), 5).params).toEqual(visibleTasks(req(role), 5).params);
        }
        const { sql } = visibleTaskLogs(req('neighbor'), 5);
        for (const param of ['$5::boolean', '= $6', '? $7']) expect(sql).toContain(param);
    });
});

describe('legacyRole', () => {
    it('lit l ancien role professional comme nurse et laisse le reste tel quel', () => {
        expect(legacyRole('professional')).toBe('nurse');
        expect(legacyRole('helper')).toBe('helper');
        expect(legacyRole(undefined)).toBeUndefined();
    });
});

describe('VISITOR_TASK_ROLE', () => {
    it('donne au Kiosk les taches des metiers de soin et de la famille, rien aux autres visiteurs', () => {
        expect(VISITOR_TASK_ROLE.nurse).toBe('nurse');
        expect(VISITOR_TASK_ROLE.physio).toBe('physio');
        expect(VISITOR_TASK_ROLE.caregiver).toBe('helper');
        expect(VISITOR_TASK_ROLE.family).toBe('family');
        expect(VISITOR_TASK_ROLE.doctor).toBeUndefined();
        expect(VISITOR_TASK_ROLE.friend).toBeUndefined();
        expect(VISITOR_TASK_ROLE.other).toBeUndefined();
    });
});

describe('kioskTaskScope', () => {
    it('un ecran appaire garde le type de visiteur declare', () => {
        expect(kioskTaskScope({ ...req(undefined), kioskDevice: { id: 'd-1' } }, 3)).toEqual({ sql: 'TRUE', params: [] });
    });

    it('une session de membre ne voit pas plus que la liste des taches', () => {
        // Un voisin qui se declare infirmier par l'API reste un voisin.
        expect(kioskTaskScope(req('neighbor'), 3)).toEqual(visibleTasks(req('neighbor'), 3));
        expect(kioskTaskScope(req('neighbor'), 3).params).toEqual([false, 'neighbor', 'm-1']);
        expect(kioskTaskScope(req('helper'), 5).sql).toContain('$5::boolean');
    });
});
