import { describe, it, expect } from 'vitest';
import {
    parseMcpAccess,
    mcpDenial,
    resolveApiUrl,
    compactForModel,
    handleMcpMessage,
    mcpRequestContext,
    pkceMatches,
    isAllowedRedirectUri,
    sameResource,
    isMcpBearer,
    type McpHandlers,
} from '../../server/src/lib/mcp';
import crypto from 'crypto';
import { aiComplete } from '../../server/src/services/ai';

describe('MCP_ACCESS', () => {
    it('stays off unless set to read or full', () => {
        expect(parseMcpAccess(undefined)).toBe('off');
        expect(parseMcpAccess('')).toBe('off');
        expect(parseMcpAccess('true')).toBe('off');
        expect(parseMcpAccess(' Read ')).toBe('read');
        expect(parseMcpAccess('FULL')).toBe('full');
    });
});

describe('mcpDenial', () => {
    it('refuses everything when off', () => {
        expect(mcpDenial('off', 'GET', '/api/tasks')).not.toBeNull();
        expect(mcpDenial('off', 'POST', '/api/mcp')).not.toBeNull();
    });

    it('lets read-only tokens GET care data, and nothing else', () => {
        expect(mcpDenial('read', 'GET', '/api/tasks')).toBeNull();
        expect(mcpDenial('read', 'GET', '/api/medications/intakes')).toBeNull();
        expect(mcpDenial('read', 'POST', '/api/tasks')).not.toBeNull();
        expect(mcpDenial('read', 'DELETE', '/api/journal/1')).not.toBeNull();
        expect(mcpDenial('read', 'POST', '/api/mcp')).toBeNull();
    });

    it('lets full tokens write care data', () => {
        expect(mcpDenial('full', 'POST', '/api/tasks')).toBeNull();
        expect(mcpDenial('full', 'PUT', '/api/tasks/1/complete')).toBeNull();
    });

    it('never reaches the AI, the account or anything that mints a credential', () => {
        for (const path of [
            '/api/ai/parse', '/api/companion/chat', '/api/voice/transcribe',
            '/api/auth/profile', '/api/auth/settings', '/api/mcp/token',
            '/api/invites', '/api/caregiver-links', '/api/kiosk/devices/pairing', '/api/calendar/token',
            '/api/handover', '/api/emergency/sheet', '/api/presence/webhook-token', '/api/presence/status',
            '/api/notifications/subscribe', '/api/integrations',
        ]) {
            expect(mcpDenial('full', 'GET', path), path).not.toBeNull();
            expect(mcpDenial('full', 'POST', path), path).not.toBeNull();
        }
    });

    it('matches whole path segments, ignoring case like Express does', () => {
        expect(mcpDenial('full', 'GET', '/api/tasksx')).not.toBeNull();
        expect(mcpDenial('full', 'GET', '/api/auth/me')).toBeNull();
        expect(mcpDenial('full', 'GET', '/api/auth/meX')).not.toBeNull();
        expect(mcpDenial('full', 'POST', '/API/Notifications/Subscribe/')).not.toBeNull();
        expect(mcpDenial('full', 'GET', '/API/TASKS')).toBeNull();
    });
});

describe('resolveApiUrl', () => {
    const base = 'http://127.0.0.1:3001';

    it('keeps /api/ paths on this server', () => {
        expect(resolveApiUrl(base, '/api/tasks')?.href).toBe(`${base}/api/tasks`);
    });

    it('refuses anything that leaves the server or /api/', () => {
        for (const path of ['//evil.example/api/x', 'http://evil.example/api/x', '\\\\evil.example/api', '/health', '/api/../health']) {
            expect(resolveApiUrl(base, path), path).toBeNull();
        }
    });
});

describe('compactForModel', () => {
    it('leaves files out and caps the size', () => {
        expect(compactForModel({ photo: 'data:image/png;base64,AAAA', name: 'x' })).toBe('{"photo":"[file omitted]","name":"x"}');
        expect(compactForModel('a'.repeat(200_000)).length).toBeLessThan(100_200);
    });
});

describe('aiComplete', () => {
    it('refuses to call a provider during an MCP request', async () => {
        const settings = { provider: 'ollama', model: 'm', base_url: 'http://127.0.0.1:1', api_key: null } as never;
        await expect(mcpRequestContext.run(true, () => aiComplete(settings, { system: '', user: '' } as never)))
            .rejects.toThrow(/not available to MCP clients/);
    });
});

describe('handleMcpMessage', () => {
    const calls: unknown[] = [];
    const handlers = (access: 'read' | 'full'): McpHandlers => ({
        access,
        catalog: () => ['GET /api/tasks'],
        request: async (call) => {
            calls.push(call);
            return { status: 200, body: { success: true, data: [] } };
        },
    });
    const rpc = (method: string, params?: object, access: 'read' | 'full' = 'read') =>
        handleMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, handlers(access)) as Promise<any>;

    it('answers initialize with a version the client asked for', async () => {
        expect((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion).toBe('2025-06-18');
        expect((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-11-25');
    });

    it('treats a message without id as a notification', async () => {
        expect(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, handlers('read'))).toBeNull();
    });

    it('offers only GET to a read-only token, and refuses the rest', async () => {
        const list = await rpc('tools/list');
        const apiTool = list.result.tools.find((t: { name: string }) => t.name === 'api_request');
        expect(apiTool.inputSchema.properties.method.enum).toEqual(['GET']);

        const refused = await rpc('tools/call', { name: 'api_request', arguments: { method: 'DELETE', path: '/api/tasks/1' } });
        expect(refused.result.isError).toBe(true);
        expect(calls).toHaveLength(0);
    });

    it('passes a full token call through, with its circle', async () => {
        const reply = await rpc('tools/call', {
            name: 'api_request',
            arguments: { method: 'post', path: '/api/tasks', circle_id: 'c1', body: { title: 'x' } },
        }, 'full');
        expect(reply.result.isError).toBe(false);
        expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/tasks', query: undefined, body: { title: 'x' }, circleId: 'c1' });
    });

    it('rejects batches, unknown tools and unknown methods', async () => {
        expect(((await handleMcpMessage([], handlers('read'))) as any).error.code).toBe(-32600);
        expect((await rpc('tools/call', { name: 'nope' })).error.code).toBe(-32602);
        expect((await rpc('resources/list')).error.code).toBe(-32601);
    });
});

describe('OAuth rules', () => {
    it('checks PKCE S256 against the verifier', () => {
        const verifier = 'a'.repeat(43);
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        expect(pkceMatches(verifier, challenge)).toBe(true);
        expect(pkceMatches('b'.repeat(43), challenge)).toBe(false);
        expect(pkceMatches('short', challenge)).toBe(false);
        expect(pkceMatches(undefined, challenge)).toBe(false);
    });

    it('sends codes only to https, or to the user\'s own machine', () => {
        expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
        expect(isAllowedRedirectUri('http://localhost:3118/callback')).toBe(true);
        expect(isAllowedRedirectUri('http://127.0.0.1/callback')).toBe(true);
        for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'myapp://cb', 'https://claude.ai/cb#frag', 'https://user:pw@claude.ai/cb', 'not a url', 42]) {
            expect(isAllowedRedirectUri(uri), String(uri)).toBe(false);
        }
    });

    it('compares resource values in canonical form', () => {
        expect(sameResource('https://Care.Example.com/api/mcp/', 'https://care.example.com/api/mcp')).toBe(true);
        expect(sameResource('https://care.example.com:443/api/mcp', 'https://care.example.com/api/mcp')).toBe(true);
        expect(sameResource('https://care.example.com/api/other', 'https://care.example.com/api/mcp')).toBe(false);
        expect(sameResource('https://evil.example/api/mcp', 'https://care.example.com/api/mcp')).toBe(false);
        expect(sameResource('nonsense', 'https://care.example.com/api/mcp')).toBe(false);
    });

    it('recognises personal and OAuth tokens, never a session JWT', () => {
        expect(isMcpBearer('ocm_x')).toBe(true);
        expect(isMcpBearer('oca_x')).toBe(true);
        expect(isMcpBearer('ocr_x')).toBe(false);
        expect(isMcpBearer('eyJhbGciOiJIUzI1NiJ9.x.y')).toBe(false);
    });
});
