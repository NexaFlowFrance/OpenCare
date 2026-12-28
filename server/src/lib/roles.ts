/**
 * The roles of a care circle, and the kiosk visitor types tied to them.
 * Everything role-related is derived from here: rights lists, task roles,
 * visitor types, and the database CHECK constraints (db.ts).
 *
 * To add a role, follow docs/ADDING_A_ROLE.md. client/src/lib/roles.ts mirrors
 * this file and tests/server/roles.test.ts keeps the two, schema.sql and the
 * labels in step.
 */

/**
 * Care jobs, mapped to the visitor type they pick on the kiosk. They all have the
 * rights of the old "professional" role (journal, vitals, medications, documents,
 * their own care visits in the agenda), tasks can be given to them, and the kiosk
 * shows those tasks when a visitor of that type checks in.
 */
export const CARE_JOBS = {
    nurse: 'nurse',
    helper: 'caregiver', // the visitor type predates the role name
    physio: 'physio',
} as const;

export type CareWorkerRole = keyof typeof CARE_JOBS;
const careJobs = Object.keys(CARE_JOBS) as CareWorkerRole[];

export type CircleRole = 'admin' | 'family' | CareWorkerRole | 'neighbor' | 'viewer';
/** Every role, in display order. */
export const CIRCLE_ROLES: CircleRole[] = ['admin', 'family', ...careJobs, 'neighbor', 'viewer'];
/** The care jobs, typed so that any role can be tested with includes(). */
export const CARE_WORKER_ROLES: CircleRole[] = careJobs;

/** Roles a task can be given to (lib/taskRoles), besides or instead of people. */
export type TaskRole = CareWorkerRole | 'family';
export const TASK_ROLES: TaskRole[] = [...careJobs, 'family'];

/** What a visitor declares on the kiosk, in display order. */
export type VisitorType = 'family' | 'friend' | (typeof CARE_JOBS)[CareWorkerRole] | 'doctor' | 'other';
export const VISITOR_TYPES: VisitorType[] = ['family', 'friend', ...Object.values(CARE_JOBS), 'doctor', 'other'];

/** Professionals on the kiosk: they can leave a note and confirm the doses due now. */
export const PROFESSIONAL_VISITOR_TYPES: VisitorType[] = [...Object.values(CARE_JOBS), 'doctor'];

/** The visitor type a member stands for on the kiosk, by role. */
export const MEMBER_VISITOR_TYPE: Record<CircleRole, VisitorType> = { admin: 'family', family: 'family', ...CARE_JOBS, neighbor: 'friend', viewer: 'other' };

/** The Contacts category matching each visitor type (members are filed the same way). */
export const VISITOR_CONTACT_CATEGORY: Record<VisitorType, string> = {
    family: 'family', friend: 'neighbor', caregiver: 'aide', nurse: 'nurse', physio: 'physio', doctor: 'doctor', other: 'other',
};

/** The tasks shown on the kiosk during a visit, by visitor type; other types get none. */
export const VISITOR_TASK_ROLE: Partial<Record<VisitorType, TaskRole>> = {
    family: 'family',
    ...Object.fromEntries(careJobs.map((role) => [CARE_JOBS[role], role])),
};
