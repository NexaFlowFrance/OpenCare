import { Router, Response, NextFunction, Application } from 'express';
import bcrypt from 'bcrypt';
import { query } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import logger from '../lib/logger';
import { mcpResourceUrl, resourceMetadataUrl } from './oauth';
import {
    ApiCall,
    MCP_TOKEN_DAYS,
    handleMcpMessage,
    hashMcpToken,
    mcpAccess,
    mcpDenial,
    newMcpToken,
    resolveApiUrl,
} from '../lib/mcp';

/**
 * /api/mcp: the MCP server (POST /) and the user's personal token (/token).
 * Off unless the operator sets MCP_ACCESS=read or full (lib/mcp).
 */
const router = Router();

const LOOPBACK_TIMEOUT_MS = 30_000;

const enabled = (_req: AuthRequest, res: Response, next: NextFunction) =>
    mcpAccess() === 'off' ? res.status(404).json({ success: false, error: 'Not found' }) : next();

// ============================================================
// Personal token, managed from Settings with a normal session
// ============================================================

// GET /api/mcp/token: server mode, the dates of the user's token (never the token),
// and the apps connected through OAuth (routes/oauth).
router.get('/token', authMiddleware, async (req: AuthRequest, res: Response) => {
    try {
        const [token, apps] = await Promise.all([
            // Only what still works: not expired, and not older than the last password change.
            query(
                `SELECT t.created_at, t.expires_at FROM mcp_tokens t JOIN users u ON u.id = t.user_id
                 WHERE t.user_id = $1 AND t.expires_at > NOW()
                   AND NOT (u.password_changed_at IS NOT NULL AND u.password_changed_at > t.created_at)`,
                [req.userId]
            ),
            query(
                `SELECT g.id, c.client_name, c.redirect_uris[1] AS redirect_uri, g.created_at, g.expires_at
                 FROM mcp_oauth_grants g JOIN mcp_oauth_clients c ON c.client_id = g.client_id JOIN users u ON u.id = g.user_id
                 WHERE g.user_id = $1 AND g.expires_at > NOW()
                   AND NOT (u.password_changed_at IS NOT NULL AND u.password_changed_at > g.created_at)
                 ORDER BY g.created_at DESC`,
                [req.userId]
            ),
        ]);
        res.json({
            success: true,
            data: {
                access: mcpAccess(),
                // The address OAuth checks: what the user must give their AI app.
                endpoint: mcpResourceUrl(),
                token: token.rows[0] ?? null,
                days: MCP_TOKEN_DAYS,
                apps: apps.rows.map(({ redirect_uri, ...app }) => ({ ...app, redirect_host: new URL(redirect_uri).host })),
            },
        });
    } catch (error) {
        logger.error('mcp.token_get_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/mcp/token { password }: create or replace the token, shown once.
// The password is asked again: a stolen 7-day session must not turn into a 90-day token.
router.post('/token', enabled, authMiddleware, async (req: AuthRequest, res: Response) => {
    try {
        const { password } = req.body ?? {};
        const result = await query('SELECT password_hash FROM users WHERE id = $1', [req.userId]);
        const hash = result.rows[0]?.password_hash;
        if (typeof password !== 'string' || !password || !hash || !(await bcrypt.compare(password, hash))) {
            // 403, not 401: the web client signs the user out on any 401.
            return res.status(403).json({ success: false, error: 'Invalid credentials' });
        }

        const token = newMcpToken();
        const saved = await query(
            `INSERT INTO mcp_tokens (user_id, token_hash, expires_at)
             VALUES ($1, $2, NOW() + make_interval(days => $3))
             ON CONFLICT (user_id) DO UPDATE
                SET token_hash = EXCLUDED.token_hash, created_at = NOW(), expires_at = EXCLUDED.expires_at
             RETURNING created_at, expires_at`,
            [req.userId, hashMcpToken(token), MCP_TOKEN_DAYS]
        );
        logger.info('mcp.token_created', { userId: req.userId });
        res.json({ success: true, data: { token, ...saved.rows[0] } });
    } catch (error) {
        logger.error('mcp.token_create_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// DELETE /api/mcp/token: revoke (allowed even once MCP is turned off)
router.delete('/token', authMiddleware, async (req: AuthRequest, res: Response) => {
    try {
        await query('DELETE FROM mcp_tokens WHERE user_id = $1', [req.userId]);
        logger.info('mcp.token_revoked', { userId: req.userId });
        res.json({ success: true });
    } catch (error) {
        logger.error('mcp.token_revoke_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// DELETE /api/mcp/apps/:id: disconnect an app the user allowed through OAuth
router.delete('/apps/:id', authMiddleware, async (req: AuthRequest, res: Response) => {
    try {
        await query('DELETE FROM mcp_oauth_grants WHERE id::text = $1 AND user_id = $2', [req.params.id, req.userId]);
        logger.info('mcp.app_revoked', { userId: req.userId });
        res.json({ success: true });
    } catch (error) {
        logger.error('mcp.app_revoke_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// ============================================================
// MCP endpoint (Streamable HTTP, stateless, JSON replies)
// ============================================================

/**
 * Every 401 on the endpoint points to the OAuth discovery metadata (RFC 9728):
 * that is how Claude finds out it must sign in.
 */
const challenge = (_req: AuthRequest, res: Response, next: NextFunction) => {
    res.set('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl()}"`);
    next();
};

interface ExpressLayer {
    regexp?: RegExp;
    route?: { path: string; methods: Record<string, boolean> };
    handle?: { stack?: ExpressLayer[] };
}

/**
 * Every "METHOD /path" this token may call, read from the routes the app mounts,
 * so the list cannot drift from the API.
 * shortcut: reads Express 4 internals (app._router, layer.regexp); revisit on Express 5.
 */
const endpointCatalog = (app: Application, access: 'read' | 'full'): string[] => {
    const lines = new Set<string>();
    const appStack: ExpressLayer[] = (app as unknown as { _router?: { stack: ExpressLayer[] } })._router?.stack ?? [];
    for (const mount of appStack) {
        if (!mount.regexp || !mount.handle?.stack) continue;
        // "^\/api\/tasks\/?(?=\/|$)" -> "/api/tasks"
        const prefix = mount.regexp.source.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\\\//g, '/');
        for (const layer of mount.handle.stack) {
            if (!layer.route || typeof layer.route.path !== 'string') continue;
            const path = prefix + (layer.route.path === '/' ? '' : layer.route.path);
            // Public routes opened by a link token never take an MCP token anyway.
            if (path.startsWith('/api/mcp') || /:\w*token/i.test(path)) continue;
            for (const method of Object.keys(layer.route.methods)) {
                const m = method.toUpperCase();
                if (m !== '_ALL' && !mcpDenial(access, m, path)) lines.add(`${m} ${path}`);
            }
        }
    }
    return [...lines];
};

/**
 * Runs one API call as the token's owner, through this same server, so it meets
 * every check a browser request meets (auth, roles, validation, rate limit by
 * the caller's address).
 */
const loopback = async (req: AuthRequest, call: ApiCall): Promise<{ status: number; body: unknown }> => {
    const url = resolveApiUrl(`http://127.0.0.1:${req.socket.localPort}`, call.path);
    if (!url) return { status: 400, body: { success: false, error: 'path must be an /api/ route of this server' } };
    for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, String(value));

    const headers: Record<string, string> = {
        Authorization: req.headers.authorization ?? '',
        // trust proxy is 1: the inner request is attributed to the real caller
        'X-Forwarded-For': req.ip ?? '',
    };
    if (call.circleId) headers['X-Circle-Id'] = call.circleId;
    if (call.body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(url, {
        method: call.method,
        headers,
        body: call.body === undefined ? undefined : JSON.stringify(call.body),
        redirect: 'manual',
        signal: AbortSignal.timeout(LOOPBACK_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => ({ success: false, error: `HTTP ${response.status}` }));
    return { status: response.status, body };
};

// POST /api/mcp: one JSON-RPC message. Only an MCP token gets here (a session is refused).
router.post('/', enabled, challenge, authMiddleware, async (req: AuthRequest, res: Response) => {
    res.removeHeader('WWW-Authenticate');
    const access = req.mcpAccess;
    if (!access) {
        return res.status(403).json({ success: false, error: 'Use a personal MCP token' });
    }
    try {
        const reply = await handleMcpMessage(req.body, {
            access,
            catalog: () => endpointCatalog(req.app, access),
            request: (call) => loopback(req, call),
        });
        if (!reply) return res.status(202).end();
        res.json(reply);
    } catch (error) {
        logger.error('mcp.request_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
    }
});

// No server-to-client stream and no sessions: GET and DELETE are refused, as the spec allows.
router.all('/', enabled, (_req, res: Response) => {
    res.status(405).set('Allow', 'POST').end();
});

export default router;
