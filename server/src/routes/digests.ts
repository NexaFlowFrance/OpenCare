import { Router } from 'express';
import { query } from '../db';
import { authMiddleware } from '../middleware/auth';
import { circleMiddleware, requireAdmin, requireRole, CircleRequest, CARE_WORKER_ROLES } from '../middleware/circle';
import { AiError } from '../services/ai';
import { generateDigestForCircle, currentWeekStart, isDigestWeek } from '../lib/digestScheduler';
import logger from '../lib/logger';
import { langFromRequest, t } from '../lib/i18n';

const router = Router();

// Weekly digests are scoped to the active care circle (X-Circle-Id header).
router.use(authMiddleware);
router.use(circleMiddleware);

// GET /api/digests : the 12 most recent weekly digests of the circle. They are
// written from vitals, missed doses and medications, so they follow the health
// read roles of /api/vitals: never a neighbor.
router.get('/', requireRole('admin', 'family', ...CARE_WORKER_ROLES, 'viewer'), async (req: CircleRequest, res) => {
    try {
        const result = await query(
            `SELECT id, to_char(week_start, 'YYYY-MM-DD') AS week_start, content, created_at
             FROM weekly_digests
             WHERE circle_id = $1
             ORDER BY week_start DESC
             LIMIT 12`,
            [req.circleId]
        );
        res.json({ success: true, data: result.rows });
    } catch (error) {
        logger.error('digest.list_error', {
            error: error instanceof Error ? error.message : String(error),
        });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/digests/generate : circle admins only. Generates (or regenerates)
// on demand the digest of the week starting at body.week_start (a Monday, not
// in the future), or of the CURRENT week when it is left out. It is rebuilt
// from today's data, so entries deleted since are no longer in it. Only the
// current week notifies: filling in past weeks (AI set up late) would send
// the family one notification per week.
router.post('/generate', requireAdmin, async (req: CircleRequest, res) => {
    const lang = langFromRequest(req);
    const weekStart = req.body?.week_start ?? currentWeekStart();
    if (!isDigestWeek(weekStart)) {
        return res.status(400).json({ success: false, error: 'INVALID_WEEK' });
    }
    try {
        const digest = await generateDigestForCircle(req.circleId!, weekStart, weekStart === currentWeekStart());
        if (!digest) {
            return res.status(400).json({ success: false, error: 'AI_NOT_CONFIGURED' });
        }
        res.json({ success: true, data: digest });
    } catch (error) {
        if (error instanceof AiError) {
            // Machine-readable code (the client maps it to a localized message);
            // `message` is a neutral text in the user's language. The provider
            // detail (which can include an internal URL) only goes to the logs.
            logger.warn('digest.generate_ai_error', { code: error.code, detail: error.message });
            return res.status(502).json({ success: false, error: error.code, message: t(lang, `ai.${error.code}`) });
        }
        logger.error('digest.generate_error', {
            error: error instanceof Error ? error.message : String(error),
        });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
