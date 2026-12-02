import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/loadEnv';
import { query } from '../db';
import logger from '../lib/logger';
import { OAUTH_ACCESS_PREFIX, hashMcpToken, isMcpBearer, mcpAccess, mcpDenial, mcpRequestContext } from '../lib/mcp';

export interface AuthRequest extends Request {
    /** Logged-in account ID */
    userId?: string;
    /**
     * Langue du compte (colonne users.language, 'fr' ou 'en'), posee par
     * authMiddleware. Sert de repli a langFromRequest() quand la requete ne
     * porte pas d'en-tete Accept-Language.
     */
    language?: string;
    /** Set when the request carries a personal MCP token instead of a session */
    mcpAccess?: 'read' | 'full';
}

/**
 * Personal MCP token (lib/mcp). Valid while MCP_ACCESS is on, for 90 days, and
 * until the next password change; limited to the routes and methods mcpDenial
 * allows. The rest of the request runs flagged, so it cannot reach the AI.
 */
const mcpTokenAuth = async (req: AuthRequest, res: Response, next: NextFunction, token: string) => {
    const access = mcpAccess();
    if (access === 'off') {
        return res.status(401).json({ success: false, error: 'MCP access is disabled on this server' });
    }
    let user: { id: string; language: string | null; stale: boolean } | undefined;
    try {
        // A personal token (Settings) or an OAuth access token (routes/oauth): same rules after this.
        const result = await query(
            token.startsWith(OAUTH_ACCESS_PREFIX)
                ? `SELECT u.id, u.language,
                          (u.password_changed_at IS NOT NULL AND u.password_changed_at > g.created_at) AS stale
                   FROM mcp_oauth_grants g JOIN users u ON u.id = g.user_id
                   WHERE g.access_token_hash = $1 AND g.access_expires_at > NOW() AND g.expires_at > NOW()`
                : `SELECT u.id, u.language,
                          (u.password_changed_at IS NOT NULL AND u.password_changed_at > t.created_at) AS stale
                   FROM mcp_tokens t JOIN users u ON u.id = t.user_id
                   WHERE t.token_hash = $1 AND t.expires_at > NOW()`,
            [hashMcpToken(token)]
        );
        user = result.rows[0];
    } catch (error) {
        logger.error('auth.mcp_token_check_failed', {
            error: error instanceof Error ? error.message : String(error),
        });
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
    if (!user || user.stale) {
        return res.status(401).json({ success: false, error: 'Invalid token' });
    }
    const denial = mcpDenial(access, req.method, req.originalUrl.split('?')[0]);
    if (denial) {
        return res.status(403).json({ success: false, error: denial });
    }
    req.userId = user.id;
    req.language = user.language ?? undefined;
    req.mcpAccess = access;
    mcpRequestContext.run(true, next);
};

export const authMiddleware = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (isMcpBearer(token)) {
        return mcpTokenAuth(req, res, next, token);
    }

    let decoded: { userId: string; iat?: number };
    try {
        if (!token) {
            return res.status(401).json({ success: false, error: 'No token provided' });
        }

        decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as { userId: string; iat?: number };
    } catch (error) {
        return res.status(401).json({ success: false, error: 'Invalid token' });
    }

    // Un jeton emis avant le dernier changement de mot de passe (reinitialisation)
    // n'est plus valable : les sessions ouvertes ailleurs sont fermees. La
    // comparaison se fait dans PostgreSQL (meme fuseau que l'ecriture de NOW()),
    // avec une seconde de tolerance car l'iat du JWT est arrondi a la seconde.
    // La meme requete rapporte la langue du compte, pour les messages serveur.
    let language: string | undefined;
    try {
        const result = await query(
            `SELECT language,
                    (password_changed_at IS NOT NULL
                     AND password_changed_at > to_timestamp($2) + interval '1 second') AS stale
             FROM users WHERE id = $1`,
            [decoded.userId, decoded.iat ?? 0]
        );
        if (result.rows.length === 0) {
            return res.status(401).json({ success: false, error: 'Invalid token' });
        }
        if (decoded.iat && result.rows[0].stale === true) {
            return res.status(401).json({ success: false, error: 'Session expired' });
        }
        language = result.rows[0].language ?? undefined;
    } catch (error) {
        logger.error('auth.password_changed_check_failed', {
            error: error instanceof Error ? error.message : String(error),
        });
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }

    req.userId = decoded.userId;
    req.language = language;
    next();
};

export const generateToken = (userId: string): string => {
    return jwt.sign({ userId }, getJwtSecret(), { algorithm: 'HS256', expiresIn: '7d' });
};
