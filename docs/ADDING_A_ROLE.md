# Adding a role

Roles live in one file, [server/src/lib/roles.ts](../server/src/lib/roles.ts). Everything else
(rights lists, task roles, kiosk visitor types, database constraints) is derived from it, and
[tests/server/roles.test.ts](../tests/server/roles.test.ts) fails if a copy or a label is missing.

There are two kinds of roles. Most new roles are the first kind.

## 1. A new care job (like nurse, helper, physio)

A care job has the same rights as the other care jobs: it writes in the journal, vitals and
medications, uploads documents, and manages its own care visits in the agenda. Tasks can be given
to it, and the kiosk shows those tasks when a visitor of that job checks in.

### Steps

1. **`server/src/lib/roles.ts`**: add one line to `CARE_JOBS`, `role: 'visitorType'`.
   - The key is the role stored in the database: lowercase letters and `_`, at most 20 characters.
   - The value is the visitor type picked on the kiosk, usually the same word
     (`helper: 'caregiver'` is the exception, for historical reasons).
   - The order of `CARE_JOBS` is the order of the role pickers and of the kiosk buttons.
2. **Copies**: add the same line to `client/src/lib/roles.ts`, and the role to `CIRCLE_ROLES`
   in `shared/src/constants.ts`.
3. **`server/schema.sql`** (fresh installs): add the role to both `CHECK (role IN ...)`
   (`circle_members`, `circle_invites`) and to `assigned_role`, and the visitor type to
   `visitor_type`. Existing installs need nothing: at startup `db.ts` widens these constraints
   to the lists of `lib/roles` (`syncInCheck`).
4. **Labels**, in `fr`, `en`, `es` and `de` under `client/src/i18n/locales/`
   (`de-CH` inherits from `de`; write `ss`, not the sharp S, or add a `de-CH` override):
   - `circle.json`: `roles.<role>` and `roleHints.<role>`
   - `nav.json`: `roles.<role>`
   - `tasks.json`: `roles.<role>`
   - `kiosk.json`: `visitors.roles.<role>` and `visitor.types.<visitorType>`
   - `visitors.json`: `types.<visitorType>`
5. **Let the compiler guide you** (`npm run build`). Tables keyed by role or visitor type must get
   an entry:
   - `server/src/lib/roles.ts` and its client copy, `VISITOR_CONTACT_CATEGORY`: the Contacts
     category of the new visitor type (one of `CONTACT_CATEGORIES`, or `other`). Members of the
     role are filed there in Contacts, and the kiosk offers that category's contacts as names
     for this visitor type
   - `server/src/lib/visits.ts`, `TYPE_LABELS`: the journal line "Paul (kiné) est arrivé(e)",
     in the four languages
   - `client/src/components/app/KioskVisitor.tsx`, `TYPE_STYLES`: colour and
     [lucide](https://lucide.dev/icons) icon of the kiosk button

   Also add the visitor type to `VISITOR_LABELS` in `server/src/lib/companionAnswers.ts` (the
   companion's answer about visits), then copy the whole file over
   `client/src/demo/companionAnswers.ts`: the demo keeps an identical copy, and a test compares them.
6. **Docs**: the role list in `DOCUMENTATION.md` ("Rôles et cercles") and in `docs/SPEC.md`
   (`circle_members`, and the header of the permission table).
7. **Check**: `npx vitest run`. Then on a test instance: invite a member with the new role,
   give a task to the role, and check in on the kiosk as that visitor type: the task shows up.

### What you get without touching anything else

- The rights of a care job: the role lists use `CARE_WORKER_ROLES` or a list built from it
  (`JOURNAL_WRITER_ROLES`, the kiosk's health lists, documents, vitals, medications, agenda).
  A few reads only single out the `neighbor` (the recipient profile in `routes/circles.ts`,
  the care plan, the dashboard, the journal): there a care job gets what every member but a
  neighbor gets.
- The role in the invite and member pickers, and in the "which job?" choice offered to admins
  for members migrated from the old "professional" role.
- Tasks for the role, their visibility, the kiosk task list during a visit.
- A professional kiosk visit: note, care plan, doses due now.
- The member in the Insights counts.

## 2. A role with rights of its own

Rarer, and a product decision first.

1. Add it to `CircleRole` and `CIRCLE_ROLES` in `server/src/lib/roles.ts` (not to `CARE_JOBS`),
   then steps 2 to 4 and 6 above, and its `MEMBER_VISITOR_TYPE` entry in both copies of `lib/roles.ts`: the visitor type its members
   stand for on the kiosk, which also files them in Contacts.
2. Decide its rights route by route. Search for `requireRole(` and the role lists
   (`JOURNAL_WRITER_ROLES` in `server/src/middleware/circle.ts`, `HEALTH_READER_ROLES` and
   `HEALTH_WRITER_ROLES` in `server/src/routes/kiosk.ts`), and for `myRole` in
   `client/src/pages/`. The server is the reference; the client only hides what the server refuses.
   Also search for `'neighbor'`: some reads refuse the neighbor alone (`=== 'neighbor'` and
   `!== 'neighbor'` in `routes/circles.ts`, `routes/carePlan.ts`, `routes/dashboard.ts`,
   `routes/journal.ts`). A new role gets health data and the recipient profile there unless
   you add it to those checks.
3. Update the permission matrix in `docs/SPEC.md`, and respect the invariants of
   [CONTRIBUTING.md](../CONTRIBUTING.md) (a `neighbor` never sees health data).
4. If tasks can be given to it, add it to `TaskRole` and `TASK_ROLES`. If it visits on the kiosk,
   add a visitor type and its entry in `VISITOR_TASK_ROLE`.

## Renaming or removing a role

`syncInCheck` only ever widens a constraint: a value removed from `lib/roles` stays allowed in the
database. Renaming or removing a role needs a data migration first, like the old "professional"
role in `db.ts`: move the rows, then replace the constraint, and keep accepting the old value from
older clients (`legacyRole` in `server/src/middleware/circle.ts`).
