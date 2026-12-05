import type { CircleRequest } from '../middleware/circle';
import type { VisitorType } from './visits';

/**
 * Taches confiees a un role (infirmier, aide a domicile, famille), en plus ou a
 * la place de personnes. Une tache de role ne se montre qu'a ce role et a ses
 * personnes assignees ; admin et famille voient toutes les taches.
 */
export const TASK_ROLES = ['nurse', 'helper', 'family'] as const;
export type TaskRole = typeof TASK_ROLES[number];

/** Taches montrees au Kiosk selon le type de visiteur ; les autres types n'en ont pas. */
export const VISITOR_TASK_ROLE: Partial<Record<VisitorType, TaskRole>> = {
    nurse: 'nurse',
    caregiver: 'helper',
    family: 'family',
};

/** null ou '' retire le role ; toute autre valeur inconnue est refusee. */
export const parseTaskRole = (value: unknown): TaskRole | null => {
    if (value === null || value === '') return null;
    if ((TASK_ROLES as readonly unknown[]).includes(value)) return value as TaskRole;
    throw new Error('INVALID_ROLE');
};

/**
 * Filtre SQL des taches visibles par le membre connecte, parametres a partir de $n.
 * Admin et famille voient tout ; les autres voient les taches sans role, celles
 * de leur role (nurse, helper) et celles qui les nomment. Le role du membre est
 * passe tel quel : neighbor et viewer ne sont jamais un assigned_role.
 */
export const visibleTasks = (req: CircleRequest, n: number) => ({
    sql: `($${n}::boolean OR assigned_role IS NULL OR assigned_role = $${n + 1} OR assigned_to ? $${n + 2})`,
    params: [
        req.circleRole === 'admin' || req.circleRole === 'family',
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
