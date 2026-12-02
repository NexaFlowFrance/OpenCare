import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { query } from '../db';
import logger from '../lib/logger';
import { getAppUrl } from '../lib/mailer';
import { normalizeEmail } from '../lib/normalize';
import { DUMMY_PASSWORD_HASH } from './auth';
import {
    MCP_TOKEN_DAYS,
    OAUTH_ACCESS_PREFIX,
    OAUTH_ACCESS_SECONDS,
    OAUTH_CODE_PREFIX,
    OAUTH_REFRESH_PREFIX,
    hashMcpToken,
    isAllowedRedirectUri,
    mcpAccess,
    newMcpToken,
    pkceMatches,
    sameResource,
} from '../lib/mcp';

/**
 * OAuth 2.1 for the MCP server, so clients that cannot send a fixed header
 * (Claude and Cowork custom connectors) sign in like a person: the user types
 * their OpenCare email and password on the consent page (/oauth/authorize in
 * the web app), the client gets a one-hour access token and a rotating refresh
 * token. The grant ends after 90 days, on a password change, when the user
 * disconnects the app in Settings, or as soon as MCP_ACCESS is off.
 *
 * Discovery (RFC 9728, RFC 8414) lives under /.well-known; public clients
 * register themselves (RFC 7591) and must use PKCE S256.
 */

const CODE_SECONDS = 600;
const SCOPE = 'mcp';

export const mcpResourceUrl = () => `${getAppUrl()}/api/mcp`;
export const resourceMetadataUrl = () => `${getAppUrl()}/.well-known/oauth-protected-resource/api/mcp`;

const enabled = (_req: Request, res: Response, next: NextFunction) =>
    mcpAccess() === 'off' ? res.status(404).json({ error: 'not_found' }) : next();

// ============================================================
// Discovery, mounted at /.well-known
// ============================================================

export const wellKnown = Router();
wellKnown.use(enabled);
wellKnown.use((_req, res, next) => {
    // Public metadata: browser-based MCP clients read it cross-origin.
    res.set('Access-Control-Allow-Origin', '*');
    next();
});

const protectedResource = (_req: Request, res: Response) => {
    res.json({
        resource: mcpResourceUrl(),
        authorization_servers: [getAppUrl()],
        scopes_supported: [SCOPE],
        bearer_methods_supported: ['header'],
        resource_name: 'OpenCare',
    });
};
wellKnown.get('/oauth-protected-resource', protectedResource);
wellKnown.get('/oauth-protected-resource/api/mcp', protectedResource);

wellKnown.get('/oauth-authorization-server', (_req, res) => {
    const base = getAppUrl();
    res.json({
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/api/oauth/token`,
        registration_endpoint: `${base}/api/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [SCOPE],
    });
});

// ============================================================
// Endpoints, mounted at /api/oauth
// ============================================================

const router = Router();
router.use(enabled);

const oauthError = (res: Response, status: number, error: string, description: string) =>
    res.status(status).json({ error, error_description: description });

// POST /api/oauth/register: dynamic client registration, public clients only.
// shortcut: unused clients and expired codes are never purged (Claude registers once
// per new connection); add a cleanup to a scheduler if the tables grow.
router.post('/register', async (req: Request, res: Response) => {
    const { redirect_uris, client_name } = req.body ?? {};
    if (!Array.isArray(redirect_uris) || redirect_uris.length === 0 || redirect_uris.length > 5 || !redirect_uris.every(isAllowedRedirectUri)) {
        return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must be 1 to 5 https URLs, or http on localhost');
    }
    const name = typeof client_name === 'string' && client_name.trim() ? client_name.trim().slice(0, 100) : 'MCP client';
    try {
        const clientId = newMcpToken('ocl_');
        const result = await query(
            `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris)
             VALUES ($1, $2, $3) RETURNING EXTRACT(EPOCH FROM created_at)::bigint AS issued_at`,
            [clientId, name, redirect_uris]
        );
        logger.info('oauth.client_registered', { clientName: name });
        res.status(201).json({
            client_id: clientId,
            client_id_issued_at: Number(result.rows[0].issued_at),
            client_name: name,
            redirect_uris,
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
        });
    } catch (error) {
        logger.error('oauth.register_failed', { error: error instanceof Error ? error.message : String(error) });
        oauthError(res, 500, 'server_error', 'Internal server error');
    }
});

interface AuthorizeParams {
    client_id?: unknown;
    redirect_uri?: unknown;
    response_type?: unknown;
    code_challenge?: unknown;
    code_challenge_method?: unknown;
    resource?: unknown;
}

/** The client behind a valid authorization request, or the reason it is not one. */
const checkAuthorize = async (p: AuthorizeParams): Promise<{ client: { client_id: string; client_name: string }; redirectUri: string } | { error: string }> => {
    if (typeof p.client_id !== 'string' || typeof p.redirect_uri !== 'string') return { error: 'invalid_request' };
    const result = await query('SELECT client_id, client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = $1', [p.client_id]);
    const client = result.rows[0];
    // Exact match only: a code never leaves for an address the client did not register.
    if (!client || !(client.redirect_uris as string[]).includes(p.redirect_uri)) return { error: 'invalid_client' };
    if (p.response_type !== 'code') return { error: 'unsupported_response_type' };
    if (p.code_challenge_method !== 'S256' || typeof p.code_challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)) {
        return { error: 'invalid_request' };
    }
    if (p.resource !== undefined && (typeof p.resource !== 'string' || !sameResource(p.resource, mcpResourceUrl()))) {
        return { error: 'invalid_target' };
    }
    return { client, redirectUri: p.redirect_uri };
};

// GET /api/oauth/consent?...: what the consent page shows, once the request is checked.
router.get('/consent', async (req: Request, res: Response) => {
    try {
        const checked = await checkAuthorize(req.query as AuthorizeParams);
        if ('error' in checked) return res.status(400).json({ success: false, error: checked.error });
        res.json({
            success: true,
            data: {
                client_name: checked.client.client_name,
                redirect_host: new URL(checked.redirectUri).host,
                access: mcpAccess(),
            },
        });
    } catch (error) {
        logger.error('oauth.consent_info_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// POST /api/oauth/consent { email, password, ...authorization request }: the user
// signs in and allows the client. Same password check and rate limit as login.
router.post('/consent', async (req: Request, res: Response) => {
    try {
        const body = req.body ?? {};
        const checked = await checkAuthorize(body);
        if ('error' in checked) return res.status(400).json({ success: false, error: checked.error });

        const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const userResult = email ? await query('SELECT id, password_hash FROM users WHERE LOWER(email) = $1', [email]) : { rows: [] };
        const user = userResult.rows[0];
        // Same time whether the account exists or not, as on login.
        const valid = await bcrypt.compare(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
        if (!user || !valid) {
            // 403, not 401: the web client signs a logged-in user out on any 401.
            return res.status(403).json({ success: false, error: 'Invalid credentials' });
        }

        const code = newMcpToken(OAUTH_CODE_PREFIX);
        await query(
            `INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
             VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(secs => $6))`,
            [hashMcpToken(code), checked.client.client_id, user.id, checked.redirectUri, body.code_challenge, CODE_SECONDS]
        );
        logger.info('oauth.consent_granted', { userId: user.id, clientName: checked.client.client_name });

        const redirect = new URL(checked.redirectUri);
        redirect.searchParams.set('code', code);
        if (typeof body.state === 'string') redirect.searchParams.set('state', body.state);
        redirect.searchParams.set('iss', getAppUrl());
        res.json({ success: true, data: { redirect: redirect.href } });
    } catch (error) {
        logger.error('oauth.consent_failed', { error: error instanceof Error ? error.message : String(error) });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

/** New access and refresh tokens for a grant; only their hashes are stored. */
const issueTokens = () => ({
    access: newMcpToken(OAUTH_ACCESS_PREFIX),
    refresh: newMcpToken(OAUTH_REFRESH_PREFIX),
});

const tokenResponse = (res: Response, tokens: { access: string; refresh: string }) =>
    res.json({
        access_token: tokens.access,
        token_type: 'Bearer',
        expires_in: OAUTH_ACCESS_SECONDS,
        refresh_token: tokens.refresh,
        scope: SCOPE,
    });

// POST /api/oauth/token (form-encoded, or JSON): authorization_code or refresh_token.
router.post('/token', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body ?? {};
    const clientId = typeof body.client_id === 'string' ? body.client_id : '';
    try {
        if (body.grant_type === 'authorization_code') {
            if (typeof body.code !== 'string') return oauthError(res, 400, 'invalid_request', 'code is required');
            // Deleting it first makes the code single-use, even when the rest fails.
            const result = await query(
                'DELETE FROM mcp_oauth_codes WHERE code_hash = $1 RETURNING *, expires_at > NOW() AS live',
                [hashMcpToken(body.code)]
            );
            const code = result.rows[0];
            if (
                !code || !code.live || code.client_id !== clientId || code.redirect_uri !== body.redirect_uri ||
                !pkceMatches(body.code_verifier, code.code_challenge) ||
                (body.resource !== undefined && !sameResource(String(body.resource), mcpResourceUrl()))
            ) {
                return oauthError(res, 400, 'invalid_grant', 'The authorization code is invalid, expired or already used');
            }
            const tokens = issueTokens();
            await query(
                `INSERT INTO mcp_oauth_grants (user_id, client_id, access_token_hash, access_expires_at, refresh_token_hash, expires_at)
                 VALUES ($1, $2, $3, NOW() + make_interval(secs => $4), $5, NOW() + make_interval(days => $6))`,
                [code.user_id, clientId, hashMcpToken(tokens.access), OAUTH_ACCESS_SECONDS, hashMcpToken(tokens.refresh), MCP_TOKEN_DAYS]
            );
            return tokenResponse(res, tokens);
        }

        if (body.grant_type === 'refresh_token') {
            if (typeof body.refresh_token !== 'string') return oauthError(res, 400, 'invalid_request', 'refresh_token is required');
            const tokens = issueTokens();
            // Rotation in one statement: the old refresh token stops working as the new one is issued.
            const result = await query(
                `UPDATE mcp_oauth_grants g
                    SET access_token_hash = $1, access_expires_at = NOW() + make_interval(secs => $2), refresh_token_hash = $3
                   FROM users u
                  WHERE g.refresh_token_hash = $4 AND g.client_id = $5 AND g.expires_at > NOW() AND u.id = g.user_id
                    AND NOT (u.password_changed_at IS NOT NULL AND u.password_changed_at > g.created_at)
                  RETURNING g.id`,
                [hashMcpToken(tokens.access), OAUTH_ACCESS_SECONDS, hashMcpToken(tokens.refresh), hashMcpToken(body.refresh_token), clientId]
            );
            if (result.rows.length === 0) {
                return oauthError(res, 400, 'invalid_grant', 'The refresh token is invalid, expired or revoked');
            }
            return tokenResponse(res, tokens);
        }

        return oauthError(res, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
    } catch (error) {
        logger.error('oauth.token_failed', { error: error instanceof Error ? error.message : String(error) });
        return oauthError(res, 500, 'server_error', 'Internal server error');
    }
});

export default router;
