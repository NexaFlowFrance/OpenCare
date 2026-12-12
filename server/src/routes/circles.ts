import { Router, Response } from 'express';
import crypto from 'crypto';
import { query, getClient } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { circleMiddleware, requireAdmin, CircleRequest, CIRCLE_ROLES, legacyRole } from '../middleware/circle';
import { broadcastToCircle } from '../lib/broadcaster';
import { langFromRequest, t } from '../lib/i18n';
import { profileUpdate, canEditMemberProfile } from '../lib/profile';
import type { Membership } from '../lib/resetRelay';
import { withPublicSettings, validateSettingsPatch, mergeCircleSettings, inheritedSettings } from '../lib/circleSettings';

const router = Router();

router.use(authMiddleware);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RECIPIENT_FIELDS = `id, circle_id, first_name, last_name, birth_date, photo_url, address, phone,
    blood_type, allergies, medical_history, mobility_notes, diet_notes, social_security_number,
    insurance_info, advance_directives, gp_name, gp_phone, notes, created_at, updated_at`;

// Le role neighbor ne voit que l'identite d'affichage du proche: la matrice de
// docs/SPEC.md lui refuse les donnees medicales et administratives.
const RECIPIENT_FIELDS_MINIMAL = 'id, circle_id, first_name, last_name, photo_url, created_at, updated_at';

// Numero de securite sociale et mutuelle: reserves a admin et family, qui les
// saisissent. Un professionnel ou un lecteur soigne sans en avoir besoin.
const RECIPIENT_FIELDS_CARE = `id, circle_id, first_name, last_name, birth_date, photo_url, address, phone,
    blood_type, allergies, medical_history, mobility_notes, diet_notes,
    advance_directives, gp_name, gp_phone, notes, created_at, updated_at`;

const recipientFieldsFor = (role: string | undefined) => {
    if (role === 'admin' || role === 'family') return RECIPIENT_FIELDS;
    return role === 'neighbor' ? RECIPIENT_FIELDS_MINIMAL : RECIPIENT_FIELDS_CARE;
};

// List the circles of the logged-in user, with their role and the recipient identity
router.get('/', async (req: AuthRequest, res: Response) => {
    try {
        const result = await query(
            `SELECT c.id, c.name, c.currency, c.settings, c.created_at, c.household_id,
                    h.name AS household_name,
                    m.role, m.color,
                    r.id AS recipient_id, r.first_name AS recipient_first_name,
                    r.last_name AS recipient_last_name, r.photo_url AS recipient_photo_url,
                    r.birth_date AS recipient_birth_date,
                    (SELECT COUNT(*) FROM circle_members cm WHERE cm.circle_id = c.id)::int AS member_count
             FROM care_circles c
             JOIN circle_members m ON m.circle_id = c.id AND m.user_id = $1
             LEFT JOIN care_recipients r ON r.circle_id = c.id
             LEFT JOIN households h ON h.id = c.household_id
             ORDER BY c.created_at`,
            [req.userId]
        );
        // Les reglages passent par le filtre public : l'empreinte du code aidant
        // du mode Kiosk n'a rien a faire dans une reponse d'API.
        res.json({ success: true, data: result.rows.map(withPublicSettings) });
    } catch (error) {
        console.error('List circles error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Create a circle around a cared-for person. The creator becomes admin.
// Optional link_circle_id: attach the new circle to the household (foyer) of an
// existing circle the requester ADMINISTERS (e.g. the spouse). copy_members then
// copies that circle's caregiver team so the family is not re-invited twice.
router.post('/', async (req: AuthRequest, res: Response) => {
    const lang = langFromRequest(req);
    const client = await getClient();
    try {
        const { name, recipient_first_name, recipient_last_name, recipient_birth_date, link_circle_id, copy_members } = req.body;
        const cleanedFirstName = typeof recipient_first_name === 'string' ? recipient_first_name.trim() : '';

        if (!cleanedFirstName) {
            return res.status(400).json({ success: false, error: t(lang, 'circles.recipientFirstNameRequired') });
        }

        const circleName = (typeof name === 'string' && name.trim()) ? name.trim() : cleanedFirstName;
        const linkCircleId = typeof link_circle_id === 'string' && UUID_RE.test(link_circle_id) ? link_circle_id : null;

        await client.query('BEGIN');

        // Resolve the household to attach to, if linking to an existing circle.
        // A linked circle also starts with that circle's currency and regional
        // preferences (units, week start, emergency numbers): same household,
        // same country, so the defaults (EUR, metric, Monday) would only have to
        // be set again by hand.
        let householdId: string | null = null;
        let currency: string | null = null;
        let settings: Record<string, unknown> = {};
        if (linkCircleId) {
            const linkResult = await client.query(
                `SELECT c.household_id, c.currency, c.settings, m.role
                 FROM care_circles c
                 JOIN circle_members m ON m.circle_id = c.id AND m.user_id = $2
                 WHERE c.id = $1`,
                [linkCircleId, req.userId]
            );
            const linkRow = linkResult.rows[0] as
                { household_id: string | null; currency: string | null; settings: unknown; role: string } | undefined;
            if (!linkRow || linkRow.role !== 'admin') {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, error: t(lang, 'circles.mustAdminLinked') });
            }
            householdId = linkRow.household_id ?? crypto.randomUUID();
            if (!linkRow.household_id) {
                await client.query('UPDATE care_circles SET household_id = $1 WHERE id = $2', [householdId, linkCircleId]);
            }
            currency = linkRow.currency;
            settings = inheritedSettings(linkRow.settings);
        }

        const circleResult = await client.query(
            `INSERT INTO care_circles (name, created_by, household_id, currency, settings)
             VALUES ($1, $2, $3, COALESCE($4, 'EUR'), $5::jsonb) RETURNING *`,
            [circleName, req.userId, householdId, currency, JSON.stringify(settings)]
        );
        const circle = circleResult.rows[0];

        await client.query(
            "INSERT INTO circle_members (circle_id, user_id, role) VALUES ($1, $2, 'admin')",
            [circle.id, req.userId]
        );

        const recipientResult = await client.query(
            `INSERT INTO care_recipients (circle_id, first_name, last_name, birth_date)
             VALUES ($1, $2, $3, $4) RETURNING ${RECIPIENT_FIELDS}`,
            [
                circle.id,
                cleanedFirstName,
                typeof recipient_last_name === 'string' ? recipient_last_name.trim() || null : null,
                recipient_birth_date || null,
            ]
        );

        // Copy the linked circle's caregiver team (except the creator, already admin).
        if (linkCircleId && copy_members === true) {
            await client.query(
                `INSERT INTO circle_members (circle_id, user_id, role, color, role_review)
                 SELECT $1, user_id, role, color, role_review FROM circle_members
                 WHERE circle_id = $2 AND user_id <> $3
                 ON CONFLICT (circle_id, user_id) DO NOTHING`,
                [circle.id, linkCircleId, req.userId]
            );
        }

        await client.query('COMMIT');
        res.json({ success: true, data: { circle, recipient: recipientResult.rows[0] } });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Create circle error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// Memberships of every circle the given people belong to (rule in lib/profile).
const membershipsAroundUsers = async (userIds: string[]): Promise<Membership[]> => {
    if (userIds.length === 0) return [];
    const result = await query(
        `SELECT user_id, circle_id, role FROM circle_members
         WHERE circle_id IN (SELECT circle_id FROM circle_members WHERE user_id = ANY($1::uuid[]))`,
        [userIds]
    );
    return result.rows as Membership[];
};

// Circle detail: circle + recipient + members
router.get('/:circleId', circleMiddleware, async (req: CircleRequest, res: Response) => {
    try {
        const [circleResult, recipientResult, membersResult] = await Promise.all([
            query('SELECT * FROM care_circles WHERE id = $1', [req.circleId]),
            query(`SELECT ${recipientFieldsFor(req.circleRole)} FROM care_recipients WHERE circle_id = $1`, [req.circleId]),
            query(
                `SELECT m.id, m.circle_id, m.user_id, m.role, m.role_review, m.color, m.created_at,
                        u.name, u.email, u.avatar_url, u.phone
                 FROM circle_members m
                 JOIN users u ON u.id = m.user_id
                 WHERE m.circle_id = $1
                 ORDER BY m.created_at`,
                [req.circleId]
            ),
        ]);

        if (circleResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Circle not found' });
        }

        // profile_editable: the "Edit profile" button, only where lib/profile allows it.
        const isAdmin = req.circleRole === 'admin';
        const around = isAdmin ? await membershipsAroundUsers(membersResult.rows.map((m) => m.user_id)) : [];
        // The phone shows here only to the admin who may edit it; the circle sees it in Contacts, if shared there.
        const members = membersResult.rows.map(({ phone, ...m }) => {
            const profile_editable = isAdmin && canEditMemberProfile(around, req.userId!, m.user_id);
            return { ...m, profile_editable, ...(profile_editable ? { phone } : {}) };
        });

        res.json({
            success: true,
            data: {
                circle: withPublicSettings(circleResult.rows[0]),
                recipient: recipientResult.rows[0] ?? null,
                members,
                my_role: req.circleRole,
            },
        });
    } catch (error) {
        console.error('Get circle error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Update circle (admin)
router.put('/:circleId', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    try {
        const { name, currency, settings } = req.body;
        const fields: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (typeof name === 'string' && name.trim()) {
            fields.push(`name = $${idx++}`);
            values.push(name.trim());
        }
        if (typeof currency === 'string' && currency.length === 3) {
            fields.push(`currency = $${idx++}`);
            values.push(currency.toUpperCase());
        }
        // Les reglages sont fusionnes, jamais remplaces : un client qui ignore
        // l'existence du code aidant l'effacerait en enregistrant autre chose.
        let settingsPatch: Record<string, unknown> | undefined;
        if (settings !== undefined) {
            const parsed = validateSettingsPatch(settings, langFromRequest(req));
            if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
            settingsPatch = parsed.patch;
        }

        if (fields.length === 0 && !settingsPatch) {
            return res.status(400).json({ success: false, error: 'No changes provided' });
        }

        let row: Record<string, unknown> | undefined;
        if (fields.length > 0) {
            values.push(req.circleId);
            const result = await query(
                `UPDATE care_circles SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
                values
            );
            row = result.rows[0];
        }
        if (settingsPatch && Object.keys(settingsPatch).length > 0) {
            await mergeCircleSettings(req.circleId!, settingsPatch);
        }
        if (!row) {
            const current = await query('SELECT * FROM care_circles WHERE id = $1', [req.circleId]);
            row = current.rows[0];
        } else if (settingsPatch) {
            const current = await query('SELECT settings FROM care_circles WHERE id = $1', [req.circleId]);
            row.settings = current.rows[0]?.settings;
        }

        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: withPublicSettings(row as { settings?: unknown }) });
    } catch (error) {
        console.error('Update circle error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Delete circle (admin). Cascades to all circle data.
router.delete('/:circleId', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    try {
        await query('DELETE FROM care_circles WHERE id = $1', [req.circleId]);
        res.json({ success: true });
    } catch (error) {
        console.error('Delete circle error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Link two existing circles into the same household/foyer (couple).
// Requester must administer BOTH circles. Keeps the "one circle = one recipient"
// invariant: only a shared household_id is set.
router.post('/:circleId/link', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    const lang = langFromRequest(req);
    try {
        const targetId = typeof req.body?.target_circle_id === 'string' ? req.body.target_circle_id : '';
        if (!UUID_RE.test(targetId) || targetId === req.circleId) {
            return res.status(400).json({ success: false, error: t(lang, 'circles.targetInvalid') });
        }

        const targetResult = await query(
            `SELECT c.household_id, m.role
             FROM care_circles c
             JOIN circle_members m ON m.circle_id = c.id AND m.user_id = $2
             WHERE c.id = $1`,
            [targetId, req.userId]
        );
        const target = targetResult.rows[0] as { household_id: string | null; role: string } | undefined;
        if (!target || target.role !== 'admin') {
            return res.status(403).json({ success: false, error: t(lang, 'circles.mustAdminBoth') });
        }

        const sourceResult = await query('SELECT household_id FROM care_circles WHERE id = $1', [req.circleId]);
        const sourceHousehold = (sourceResult.rows[0]?.household_id as string | null) ?? null;
        const targetHousehold = target.household_id;

        if (sourceHousehold && targetHousehold && sourceHousehold !== targetHousehold) {
            return res.status(400).json({ success: false, error: t(lang, 'circles.alreadyInHousehold') });
        }

        const householdId = sourceHousehold ?? targetHousehold ?? crypto.randomUUID();
        await query(
            'UPDATE care_circles SET household_id = $1 WHERE id = ANY($2::uuid[])',
            [householdId, [req.circleId, targetId]]
        );

        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        await broadcastToCircle(targetId, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: { household_id: householdId } });
    } catch (error) {
        console.error('Link circle error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Leave the household/foyer (admin). Clears this circle's household_id; if a single
// circle is left in that household, clears it too (no lonely foyer).
router.delete('/:circleId/link', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    const client = await getClient();
    try {
        await client.query('BEGIN');

        const current = await client.query('SELECT household_id FROM care_circles WHERE id = $1', [req.circleId]);
        const householdId = (current.rows[0]?.household_id as string | null) ?? null;
        if (!householdId) {
            await client.query('COMMIT');
            return res.json({ success: true });
        }

        // Verrouille tout le foyer dans un ordre stable (par id) pour serialiser
        // deux departs concurrents sans interblocage.
        await client.query(
            'SELECT id FROM care_circles WHERE household_id = $1 ORDER BY id FOR UPDATE',
            [householdId]
        );

        await client.query('UPDATE care_circles SET household_id = NULL WHERE id = $1', [req.circleId]);

        const remaining = await client.query('SELECT id FROM care_circles WHERE household_id = $1', [householdId]);
        let lonelyId: string | null = null;
        if (remaining.rows.length === 1) {
            lonelyId = remaining.rows[0].id as string;
            await client.query('UPDATE care_circles SET household_id = NULL WHERE id = $1', [lonelyId]);
        }

        // Plus aucun cercle dans ce foyer: on retire la ligne households (nom inclus).
        await client.query(
            'DELETE FROM households WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM care_circles WHERE household_id = $1)',
            [householdId]
        );

        await client.query('COMMIT');

        if (lonelyId) await broadcastToCircle(lonelyId, { type: 'update', entity: 'circle', action: 'updated' });
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Unlink circle error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// Rename the household/foyer (admin). Creates the households row lazily (the
// link flows only set a shared household_id; the name is added on demand).
router.put('/:circleId/household', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    const lang = langFromRequest(req);
    try {
        const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 255) : '';

        const current = await query('SELECT household_id FROM care_circles WHERE id = $1', [req.circleId]);
        const householdId = (current.rows[0]?.household_id as string | null) ?? null;
        if (!householdId) {
            return res.status(400).json({ success: false, error: t(lang, 'circles.notInHousehold') });
        }

        const result = await query(
            `INSERT INTO households (id, name, created_by) VALUES ($1, $2, $3)
             ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
             RETURNING name`,
            [householdId, name || null, req.userId]
        );

        // Tous les cercles du foyer voient le changement.
        const siblings = await query('SELECT id FROM care_circles WHERE household_id = $1', [householdId]);
        for (const row of siblings.rows as Array<{ id: string }>) {
            await broadcastToCircle(row.id, { type: 'update', entity: 'circle', action: 'updated' });
        }

        res.json({ success: true, data: { household_name: result.rows[0]?.name ?? null } });
    } catch (error) {
        console.error('Rename household error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Update a member's role or color (admin). The last admin cannot be demoted.
router.put('/:circleId/members/:memberId', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    const lang = langFromRequest(req);
    try {
        const { color } = req.body;
        const role = legacyRole(req.body.role);
        const validRoles: string[] = CIRCLE_ROLES;

        const memberResult = await query(
            'SELECT id, role FROM circle_members WHERE id = $1 AND circle_id = $2',
            [req.params.memberId, req.circleId]
        );
        if (memberResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Member not found' });
        }

        const fields: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (typeof role === 'string') {
            if (!validRoles.includes(role)) {
                return res.status(400).json({ success: false, error: 'Invalid role' });
            }
            if (memberResult.rows[0].role === 'admin' && role !== 'admin') {
                const admins = await query(
                    "SELECT COUNT(*)::int AS count FROM circle_members WHERE circle_id = $1 AND role = 'admin'",
                    [req.circleId]
                );
                if (admins.rows[0].count <= 1) {
                    return res.status(400).json({ success: false, error: t(lang, 'circles.keepOneAdmin') });
                }
            }
            fields.push(`role = $${idx++}`);
            values.push(role);
            // An admin picking the role (even the same one) settles a migrated "professional".
            fields.push('role_review = FALSE');
        }

        if (typeof color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(color)) {
            fields.push(`color = $${idx++}`);
            values.push(color);
        }

        if (fields.length === 0) {
            return res.status(400).json({ success: false, error: 'No changes provided' });
        }

        values.push(req.params.memberId);
        const result = await query(
            `UPDATE circle_members SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
            values
        );

        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        console.error('Update member error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Edit a member's name or photo (admin), with the same rules as PUT /api/auth/profile.
// The profile belongs to the account, so it changes in every circle of that member:
// only an admin of each of those circles may change it (lib/profile).
// Email and password stay with the person: setting the email would hand over the account.
router.put('/:circleId/members/:memberId/profile', circleMiddleware, requireAdmin, async (req: CircleRequest, res: Response) => {
    const lang = langFromRequest(req);
    try {
        if (!UUID_RE.test(req.params.memberId)) {
            return res.status(404).json({ success: false, error: 'Member not found' });
        }
        const memberResult = await query(
            'SELECT user_id FROM circle_members WHERE id = $1 AND circle_id = $2',
            [req.params.memberId, req.circleId]
        );
        const targetUserId: string | undefined = memberResult.rows[0]?.user_id;
        if (!targetUserId) {
            return res.status(404).json({ success: false, error: 'Member not found' });
        }
        const memberships = await membershipsAroundUsers([targetUserId]);
        if (!canEditMemberProfile(memberships, req.userId!, targetUserId)) {
            return res.status(403).json({ success: false, error: t(lang, 'circles.profileOtherCircles') });
        }

        const update = profileUpdate(req.body, lang);
        if ('error' in update) {
            return res.status(400).json({ success: false, error: update.error });
        }
        const { fields, values } = update;

        values.push(targetUserId);
        const result = await query(
            `UPDATE users SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING id, name, avatar_url`,
            values
        );

        // The new name shows in each of the member's circles.
        const circleIds = new Set(memberships.filter((m) => m.user_id === targetUserId).map((m) => m.circle_id));
        await Promise.all([...circleIds].map((id) => broadcastToCircle(id, { type: 'update', entity: 'circle', action: 'updated' })));
        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        console.error('Update member profile error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Remove a member (admin), or leave the circle (any member removing themselves).
router.delete('/:circleId/members/:memberId', circleMiddleware, async (req: CircleRequest, res: Response) => {
    const lang = langFromRequest(req);
    try {
        const memberResult = await query(
            'SELECT id, user_id, role FROM circle_members WHERE id = $1 AND circle_id = $2',
            [req.params.memberId, req.circleId]
        );
        if (memberResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Member not found' });
        }

        const member = memberResult.rows[0];
        const isSelf = member.user_id === req.userId;

        if (!isSelf && req.circleRole !== 'admin') {
            return res.status(403).json({ success: false, error: 'Insufficient role' });
        }

        if (member.role === 'admin') {
            const admins = await query(
                "SELECT COUNT(*)::int AS count FROM circle_members WHERE circle_id = $1 AND role = 'admin'",
                [req.circleId]
            );
            if (admins.rows[0].count <= 1) {
                return res.status(400).json({ success: false, error: t(lang, 'circles.keepOneAdmin') });
            }
        }

        await query('DELETE FROM circle_members WHERE id = $1', [req.params.memberId]);
        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true });
    } catch (error) {
        console.error('Remove member error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// Recipient profile
router.get('/:circleId/recipient', circleMiddleware, async (req: CircleRequest, res: Response) => {
    try {
        const result = await query(
            `SELECT ${recipientFieldsFor(req.circleRole)} FROM care_recipients WHERE circle_id = $1`,
            [req.circleId]
        );
        res.json({ success: true, data: result.rows[0] ?? null });
    } catch (error) {
        console.error('Get recipient error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

const RECIPIENT_UPDATABLE = [
    'first_name', 'last_name', 'birth_date', 'photo_url', 'address', 'phone',
    'blood_type', 'allergies', 'medical_history', 'mobility_notes', 'diet_notes',
    'social_security_number', 'insurance_info', 'advance_directives',
    'gp_name', 'gp_phone', 'notes',
] as const;

// Update the recipient profile (admin and family only: sensitive medical data)
router.put('/:circleId/recipient', circleMiddleware, async (req: CircleRequest, res: Response) => {
    const lang = langFromRequest(req);
    try {
        if (req.circleRole !== 'admin' && req.circleRole !== 'family') {
            return res.status(403).json({ success: false, error: 'Insufficient role' });
        }

        const fields: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        for (const field of RECIPIENT_UPDATABLE) {
            if (field in req.body) {
                const value = req.body[field];
                if (field === 'first_name') {
                    if (typeof value !== 'string' || !value.trim()) {
                        return res.status(400).json({ success: false, error: t(lang, 'circles.firstNameRequired') });
                    }
                    fields.push(`first_name = $${idx++}`);
                    values.push(value.trim());
                } else {
                    fields.push(`${field} = $${idx++}`);
                    values.push(value === '' ? null : value);
                }
            }
        }

        if (fields.length === 0) {
            return res.status(400).json({ success: false, error: 'No changes provided' });
        }

        values.push(req.circleId);
        const result = await query(
            `UPDATE care_recipients SET ${fields.join(', ')} WHERE circle_id = $${idx} RETURNING ${RECIPIENT_FIELDS}`,
            values
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Recipient not found' });
        }

        await broadcastToCircle(req.circleId!, { type: 'update', entity: 'circle', action: 'updated' });
        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        console.error('Update recipient error:', error);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
