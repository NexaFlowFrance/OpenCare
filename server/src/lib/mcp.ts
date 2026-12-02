import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';

/**
 * MCP server (Model Context Protocol): lets an AI client such as Claude Code
 * read, or also change, what its user can see in the app, through /api/mcp.
 *
 * The operator picks the mode with MCP_ACCESS (off by default). Each user then
 * creates a personal token in Settings. Every check lives here and in
 * authMiddleware, so a token gets the same answer whether it calls /api/mcp or
 * the REST API directly.
 */

export type McpAccess = 'off' | 'read' | 'full';

/** Anything but "read" or "full" leaves MCP off. */
export const parseMcpAccess = (value: string | undefined): McpAccess => {
    const mode = value?.trim().toLowerCase();
    return mode === 'read' || mode === 'full' ? mode : 'off';
};

export const mcpAccess = (): McpAccess => parseMcpAccess(process.env.MCP_ACCESS);

export const MCP_TOKEN_PREFIX = 'ocm_';
export const MCP_TOKEN_DAYS = 90;

export const newMcpToken = (prefix: string = MCP_TOKEN_PREFIX): string => prefix + crypto.randomBytes(32).toString('base64url');

// OAuth 2.1 (routes/oauth): for clients that cannot send a fixed header, such as
// Claude's custom connectors. Access tokens live an hour, refresh tokens rotate,
// and the grant itself ends after MCP_TOKEN_DAYS like a personal token.
export const OAUTH_ACCESS_PREFIX = 'oca_';
export const OAUTH_REFRESH_PREFIX = 'ocr_';
export const OAUTH_CODE_PREFIX = 'occ_';
export const OAUTH_ACCESS_SECONDS = 3600;

export const isMcpBearer = (token: string): boolean =>
    token.startsWith(MCP_TOKEN_PREFIX) || token.startsWith(OAUTH_ACCESS_PREFIX);

/** PKCE S256 (RFC 7636): the only method offered. */
export const pkceMatches = (verifier: unknown, challenge: string): boolean =>
    typeof verifier === 'string' &&
    /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier) &&
    crypto.createHash('sha256').update(verifier).digest('base64url') === challenge;

/** Where a client may send the user back: https, or the user's own machine (RFC 8252). */
export const isAllowedRedirectUri = (uri: unknown): boolean => {
    if (typeof uri !== 'string' || uri.length > 500) return false;
    let url: URL;
    try {
        url = new URL(uri);
    } catch {
        return false;
    }
    if (url.hash || url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
};

/** RFC 8707 resource values compare in canonical form: lowercase scheme and host, no trailing slash. */
export const sameResource = (a: string, b: string): boolean => {
    const canonical = (value: string) => {
        const url = new URL(value);
        return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`;
    };
    try {
        return canonical(a) === canonical(b);
    } catch {
        return false;
    }
};

/** Tokens are stored as a SHA-256 hash only: a database dump does not hand them out. */
export const hashMcpToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/**
 * What an MCP token may reach: the care data a user sees in the app. Left out on
 * purpose: everything that calls OpenCare's AI provider (/api/ai, /api/companion,
 * /api/voice), the account itself (password, profile, settings, MCP token), and
 * every route that creates or reveals a credential (invites, caregiver links,
 * kiosk pairing, calendar feed, handover and emergency public links, presence
 * webhook, push subscriptions, integration secrets).
 */
const MCP_ALLOWED = [
    '/api/auth/me',
    '/api/circles',
    '/api/journal',
    '/api/vitals',
    '/api/medications',
    '/api/events',
    '/api/tasks',
    '/api/shopping',
    '/api/expenses',
    '/api/messages',
    '/api/documents',
    '/api/contacts',
    '/api/emergency/payload',
    '/api/visits',
    '/api/insights',
    '/api/story',
    '/api/presence/signals',
    '/api/presence/rule',
    '/api/heatwave',
    '/api/digests',
    '/api/dashboard',
    '/api/care-plan',
    '/api/escalation',
    '/api/notifications',
    '/api/notes',
    '/api/data',
];

/** Sub-paths of allowed prefixes that still mint or reveal a credential. */
const MCP_DENIED = ['/api/notifications/subscribe'];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * Why an MCP token may not make this request, or null when it may. `path` is
 * the URL path without the query string. Express matches routes ignoring case,
 * so the check does too.
 */
export const mcpDenial = (access: McpAccess, method: string, path: string): string | null => {
    if (access === 'off') return 'MCP access is disabled on this server';
    const p = path.toLowerCase();
    const m = method.toUpperCase();
    if (p === '/api/mcp') return m === 'POST' ? null : 'Method not allowed';
    if (!MCP_ALLOWED.some((prefix) => under(p, prefix)) || MCP_DENIED.some((prefix) => under(p, prefix))) {
        return 'Not available to MCP clients';
    }
    if (access === 'read' && m !== 'GET' && m !== 'HEAD') return 'Read-only MCP access';
    return null;
};

/**
 * Set for the whole of a request authenticated by an MCP token. aiFetch() checks
 * it, so no route an MCP client reaches can spend the circle's AI provider key.
 */
export const mcpRequestContext = new AsyncLocalStorage<true>();
export const isMcpRequest = (): boolean => mcpRequestContext.getStore() === true;

/**
 * Resolves a tool's `path` against this server. Null for anything that would
 * leave it ("//host", "http://host") or fall outside /api/.
 */
export const resolveApiUrl = (base: string, path: string): URL | null => {
    let url: URL;
    try {
        url = new URL(path, base);
    } catch {
        return null;
    }
    return url.origin === new URL(base).origin && url.pathname.startsWith('/api/') ? url : null;
};

const MAX_TOOL_TEXT = 100_000;

/**
 * JSON for the model. Files travel as data URLs (photos, documents, avatars):
 * useless to a model and big enough to fill its context, so they are left out.
 */
export const compactForModel = (value: unknown): string => {
    const text = JSON.stringify(value, (_key, v) => (typeof v === 'string' && v.startsWith('data:') ? '[file omitted]' : v)) ?? 'null';
    return text.length > MAX_TOOL_TEXT
        ? `${text.slice(0, MAX_TOOL_TEXT)}\n[truncated: ${text.length} characters in all, narrow the request]`
        : text;
};

// ============================================================
// JSON-RPC over Streamable HTTP, stateless: one POST, one JSON reply.
// ============================================================

export interface ApiCall {
    method: string;
    path: string;
    query?: Record<string, string | number | boolean>;
    body?: unknown;
    circleId?: string;
}

export interface McpHandlers {
    access: 'read' | 'full';
    /** "GET /api/tasks" lines this token may call */
    catalog: () => string[];
    request: (call: ApiCall) => Promise<{ status: number; body: unknown }>;
}

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

const tools = (access: 'read' | 'full') => [
    {
        name: 'list_endpoints',
        description: 'List the OpenCare API routes this token may call, as "METHOD /path" lines. Call it first.',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
    },
    {
        name: 'api_request',
        description:
            'Call one OpenCare API route from list_endpoints. Replies are the route\'s JSON: { success, data } or { success: false, error }. ' +
            'Most routes belong to a care circle: pass circle_id (the id from GET /api/circles). ' +
            (access === 'read' ? 'This token is read-only: GET only.' : 'Read a resource with GET before changing it, to learn its fields.'),
        inputSchema: {
            type: 'object',
            properties: {
                method: { type: 'string', enum: access === 'read' ? ['GET'] : ['GET', ...WRITE_METHODS] },
                path: { type: 'string', description: 'Route from list_endpoints with its parameters filled in, e.g. /api/tasks/<id>/complete' },
                circle_id: { type: 'string', description: 'Care circle id, for circle routes' },
                query: { type: 'object', description: 'Query string parameters', additionalProperties: { type: ['string', 'number', 'boolean'] } },
                ...(access === 'full' ? { body: { type: 'object', description: 'JSON body for POST, PUT and PATCH' } } : {}),
            },
            required: ['method', 'path'],
        },
        annotations: { readOnlyHint: access === 'read', destructiveHint: access === 'full', openWorldHint: false },
    },
];

const textResult = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });

const callTool = async (params: Record<string, unknown>, handlers: McpHandlers) => {
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    if (params.name === 'list_endpoints') {
        return textResult(handlers.catalog().join('\n'));
    }
    const method = typeof args.method === 'string' ? args.method.toUpperCase() : 'GET';
    if (method !== 'GET' && !(handlers.access === 'full' && WRITE_METHODS.includes(method))) {
        return textResult(handlers.access === 'read' ? 'Read-only MCP access: only GET is allowed' : `Unsupported method ${method}`, true);
    }
    if (typeof args.path !== 'string' || !args.path) return textResult('path is required', true);
    const query = args.query && typeof args.query === 'object' && !Array.isArray(args.query)
        ? (args.query as ApiCall['query'])
        : undefined;
    const { status, body } = await handlers.request({
        method,
        path: args.path,
        query,
        body: method === 'GET' ? undefined : args.body,
        circleId: typeof args.circle_id === 'string' && args.circle_id ? args.circle_id : undefined,
    });
    return textResult(compactForModel(body), status >= 400);
};

/** One JSON-RPC message in, the reply out (null for a notification: answer 202). */
export const handleMcpMessage = async (message: unknown, handlers: McpHandlers): Promise<object | null> => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
        return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request: send one JSON-RPC message per POST' } };
    }
    const msg = message as { id?: string | number; method?: unknown; params?: Record<string, unknown> };
    if (msg.id === undefined) return null;
    const ok = (result: object) => ({ jsonrpc: '2.0', id: msg.id, result });
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

    switch (msg.method) {
        case 'initialize': {
            const requested = params.protocolVersion;
            return ok({
                protocolVersion: typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
                capabilities: { tools: {} },
                serverInfo: { name: 'opencare', version: '1.2.3' },
                instructions:
                    `OpenCare: a family care circle (journal, medications, calendar, tasks, health). Access: ${handlers.access === 'read' ? 'read-only' : 'read and write'}. ` +
                    'Start with GET /api/circles, then list_endpoints. The data is personal health information: keep it within this conversation.',
            });
        }
        case 'ping':
            return ok({});
        case 'tools/list':
            return ok({ tools: tools(handlers.access) });
        case 'tools/call':
            if (params.name !== 'list_endpoints' && params.name !== 'api_request') {
                return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown tool: ${String(params.name)}` } };
            }
            return ok(await callTool(params, handlers));
        default:
            return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${String(msg.method)}` } };
    }
};
