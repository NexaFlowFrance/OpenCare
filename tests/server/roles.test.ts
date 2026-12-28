import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as server from '../../server/src/lib/roles';
import * as client from '../../client/src/lib/roles';
import { CIRCLE_ROLES as SHARED_ROLES } from '../../shared/src/constants';
import { syncInCheck } from '../../server/src/db';
import { VISITOR_LABELS } from '../../server/src/lib/companionAnswers';

/**
 * Adding a role (docs/ADDING_A_ROLE.md) starts in server/src/lib/roles.ts. These
 * checks catch the places that cannot follow it on their own: the client copy,
 * shared, schema.sql for fresh installs, and the labels in every language.
 */

const root = path.resolve(__dirname, '../..');
const sorted = (values: readonly string[]) => [...values].sort();

describe('one list of roles', () => {
    it('the client copy matches the server', () => {
        expect(client.CARE_JOBS).toEqual(server.CARE_JOBS);
        expect(client.CIRCLE_ROLES).toEqual(server.CIRCLE_ROLES);
        expect(client.CARE_WORKER_ROLES).toEqual(server.CARE_WORKER_ROLES);
        expect(client.TASK_ROLES).toEqual(server.TASK_ROLES);
        expect(client.VISITOR_TYPES).toEqual(server.VISITOR_TYPES);
        expect(client.PROFESSIONAL_VISITOR_TYPES).toEqual(server.PROFESSIONAL_VISITOR_TYPES);
        expect(client.MEMBER_VISITOR_TYPE).toEqual(server.MEMBER_VISITOR_TYPE);
        expect(client.VISITOR_CONTACT_CATEGORY).toEqual(server.VISITOR_CONTACT_CATEGORY);
    });

    it('members keep the Contacts category they had, and the kiosk offers them under the matching visitor type', () => {
        const category = (role: server.CircleRole) => server.VISITOR_CONTACT_CATEGORY[server.MEMBER_VISITOR_TYPE[role]];
        expect(Object.fromEntries(server.CIRCLE_ROLES.map((role) => [role, category(role)]))).toEqual({
            admin: 'family', family: 'family', nurse: 'nurse', helper: 'aide', physio: 'physio', neighbor: 'neighbor', viewer: 'other',
        });
    });

    it('shared matches the server', () => {
        expect([...SHARED_ROLES]).toEqual(server.CIRCLE_ROLES);
    });

    it('every care job is a role, a task role and a kiosk visitor type that shows its tasks', () => {
        for (const role of server.CARE_WORKER_ROLES) {
            const visitor = server.CARE_JOBS[role as keyof typeof server.CARE_JOBS];
            expect(server.CIRCLE_ROLES).toContain(role);
            expect(server.TASK_ROLES).toContain(role);
            expect(server.VISITOR_TYPES).toContain(visitor);
            expect(server.PROFESSIONAL_VISITOR_TYPES).toContain(visitor);
            expect(server.VISITOR_TASK_ROLE[visitor]).toBe(role);
        }
    });
});

describe('database constraints', () => {
    const schema = fs.readFileSync(path.join(root, 'server/schema.sql'), 'utf8');
    const checks = (column: string) =>
        [...schema.matchAll(new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)\\)`, 'g'))]
            .map((m) => sorted(m[1].split(',').map((v) => v.trim().replace(/'/g, ''))));

    it('schema.sql (fresh installs) allows exactly the roles of lib/roles', () => {
        expect(checks('role')).toEqual([sorted(server.CIRCLE_ROLES), sorted(server.CIRCLE_ROLES)]);
        expect(checks('assigned_role')).toEqual([sorted(server.TASK_ROLES)]);
        expect(checks('visitor_type')).toEqual([sorted(server.VISITOR_TYPES)]);
    });

    it('db.ts widens an existing constraint until every value is in it', () => {
        const sql = syncInCheck('tasks', 'assigned_role', ['nurse', 'physio']);
        expect(sql).toContain("conname = 'tasks_assigned_role_check'");
        expect(sql).toContain("LIKE ALL (ARRAY['%''nurse''%', '%''physio''%'])");
        expect(sql).toContain("CHECK (assigned_role IN ('nurse', 'physio'))");
        expect(() => syncInCheck('tasks', 'assigned_role', ["x'); DROP TABLE tasks; --"])).toThrow();
    });
});

describe('labels', () => {
    const LANGS = ['fr', 'en', 'es', 'de'];
    const load = (lang: string, ns: string) =>
        JSON.parse(fs.readFileSync(path.join(root, 'client/src/i18n/locales', lang, `${ns}.json`), 'utf8'));
    const keysOf = (obj: Record<string, unknown>) => Object.keys(obj);

    it.each(LANGS)('every role and visitor type has a label (%s)', (lang) => {
        const circle = load(lang, 'circle');
        const kiosk = load(lang, 'kiosk');
        for (const role of server.CIRCLE_ROLES) {
            expect(keysOf(circle.roles), `circle.roles.${role}`).toContain(role);
            expect(keysOf(circle.roleHints), `circle.roleHints.${role}`).toContain(role);
            expect(keysOf(load(lang, 'nav').roles), `nav.roles.${role}`).toContain(role);
            expect(keysOf(kiosk.visitors.roles), `kiosk.visitors.roles.${role}`).toContain(role);
        }
        for (const role of server.TASK_ROLES) {
            expect(keysOf(load(lang, 'tasks').roles), `tasks.roles.${role}`).toContain(role);
        }
        for (const type of server.VISITOR_TYPES) {
            expect(keysOf(kiosk.visitor.types), `kiosk.visitor.types.${type}`).toContain(type);
            expect(keysOf(load(lang, 'visitors').types), `visitors.types.${type}`).toContain(type);
            expect(keysOf(VISITOR_LABELS[lang as keyof typeof VISITOR_LABELS]), `companion VISITOR_LABELS.${lang}.${type}`).toContain(type);
        }
    });
});
