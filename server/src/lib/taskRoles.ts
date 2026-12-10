import type { CircleRequest } from '../middleware/circle';
import { TASK_ROLES, type TaskRole } from './roles';

/**
 * Taches confiees a un role (les metiers de soin et la famille, lib/roles), en plus
 * ou a la place de personnes. Une tache de role ne se montre qu'a ce role et a ses
 * personnes assignees ; admin et famille voient toutes les taches.
 */
export { TASK_ROLES, VISITOR_TASK_ROLE, type TaskRole } from './roles';

/** null ou '' retire le role ; toute autre valeur inconnue est refusee. */
export const parseTaskRole = (value: unknown): TaskRole | null => {
    if (value === null || value === '') return null;
    if ((TASK_ROLES as readonly unknown[]).includes(value)) return value as TaskRole;
    throw new Error('INVALID_ROLE');
};

/**
 * Filtre SQL des taches visibles par le membre connecte, parametres a partir de $n.
 * Admin, famille et lecteur (qui voit tout, sans ecrire) voient tout ; les autres
 * voient les taches sans role, celles de leur role (nurse, helper, physio) et celles
 * qui les nomment. Le role du membre est passe tel quel : neighbor et viewer ne sont
 * jamais un assigned_role.
 */
export const visibleTasks = (req: CircleRequest, n: number) => ({
    sql: `($${n}::boolean OR assigned_role IS NULL OR assigned_role = $${n + 1} OR assigned_to ? $${n + 2})`,
    params: [
        req.circleRole === 'admin' || req.circleRole === 'family' || req.circleRole === 'viewer',
        req.circleRole ?? null,
        req.memberId ?? '',
    ] as unknown[],
});

/**
 * Kiosk visit tasks. The visitor type is self-declared: on a paired screen that is
 * the home's trust model, but a member session (any member can check in through the
 * API) gets no more than visibleTasks, or it could declare a nurse visit to read them.
 */
export const kioskTaskScope = (req: CircleRequest & { kioskDevice?: unknown }, n: number) =>
    req.kioskDevice ? { sql: 'TRUE', params: [] as unknown[] } : visibleTasks(req, n);
