import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { AlertCircle, AlertTriangle, Bot, Check, Copy, KeyRound, Loader2, Trash2 } from 'lucide-react';
import { Card, CardContent, Button, Input } from '../ui';
import { api, API_BASE_URL } from '../../lib/api';
import { serverUrl } from '../../lib/serverUrl';
import { dateLocale } from '../../i18n/format';

interface McpInfo {
    access: 'off' | 'read' | 'full';
    /** Connector address, as the server checks it in OAuth (APP_URL + /api/mcp) */
    endpoint?: string;
    token: { created_at: string; expires_at: string } | null;
    days: number;
    /** Apps the user allowed through OAuth (Claude, Cowork...) */
    apps: { id: string; client_name: string; redirect_host: string; created_at: string; expires_at: string }[];
}

/**
 * Connecting an AI app (Claude, Cowork, Claude Code...) to the MCP server: the
 * connector address and its steps, the apps connected through OAuth, and the
 * personal token for tools that send a fixed header. Hidden unless the operator
 * turned MCP on (MCP_ACCESS): the mode is the server's, not the user's.
 */
const McpAccessCard: React.FC = () => {
    const { t } = useTranslation();
    const [info, setInfo] = useState<McpInfo | null>(null);
    const [askPassword, setAskPassword] = useState(false);
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [newToken, setNewToken] = useState('');
    const [copied, setCopied] = useState<'url' | 'token' | null>(null);

    const load = async () => {
        try {
            const response = await api.get<{ success: boolean; data: McpInfo }>('/api/mcp/token');
            setInfo(response.data);
        } catch {
            setInfo(null);
        }
    };

    useEffect(() => {
        void load();
    }, []);

    if (info?.access !== 'read' && info?.access !== 'full') return null;

    const endpoint = info.endpoint ?? serverUrl(API_BASE_URL, window.location.origin, '/api/mcp');
    const day = (iso: string) => format(new Date(iso), 'PPP', { locale: dateLocale() });

    const create = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await api.post<{ success: boolean; data: { token: string } }>('/api/mcp/token', { password });
            setNewToken(response.data.token);
            setPassword('');
            setAskPassword(false);
            setCopied(null);
            await load();
        } catch (err) {
            const message = err instanceof Error ? err.message : '';
            setError(message === 'Invalid credentials' ? t('settings:mcp.wrongPassword') : message || t('settings:mcp.error'));
        } finally {
            setBusy(false);
        }
    };

    const revoke = async () => {
        if (!window.confirm(t('settings:mcp.revokeConfirm'))) return;
        setBusy(true);
        setError('');
        try {
            await api.delete('/api/mcp/token');
            setNewToken('');
            await load();
        } catch {
            setError(t('settings:mcp.error'));
        } finally {
            setBusy(false);
        }
    };

    const disconnect = async (id: string) => {
        if (!window.confirm(t('settings:mcp.disconnectConfirm'))) return;
        setBusy(true);
        setError('');
        try {
            await api.delete(`/api/mcp/apps/${encodeURIComponent(id)}`);
            await load();
        } catch {
            setError(t('settings:mcp.error'));
        } finally {
            setBusy(false);
        }
    };

    const copy = async (what: 'url' | 'token') => {
        try {
            await navigator.clipboard.writeText(what === 'url' ? endpoint : newToken);
            setCopied(what);
        } catch {
            /* clipboard unavailable: the text stays selectable */
        }
    };

    return (
        <Card>
            <CardContent className="p-6">
                <div className="flex items-start gap-4">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-card bg-primary-soft text-primary">
                        <Bot className="h-5 w-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <h3 className="text-caption font-semibold text-foreground">{t('settings:mcp.title')}</h3>
                        <p className="mt-1 text-micro text-muted-foreground">{t('settings:mcp.subtitle')}</p>
                        <p className="mt-2 text-micro font-medium text-foreground">
                            {info.access === 'read' ? t('settings:mcp.modeRead') : t('settings:mcp.modeFull')}
                        </p>
                        <p className="mt-2 flex items-start gap-1.5 text-micro text-muted-foreground">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            {t('settings:mcp.privacy')}
                        </p>
                        <p className="mt-3 text-micro font-medium text-foreground">{t('settings:mcp.connectorUrl')}</p>
                        <div className="mt-1 flex items-center gap-2">
                            <code className="min-w-0 flex-1 select-all break-all rounded bg-surface-2 px-2 py-1.5 text-micro">{endpoint}</code>
                            <Button variant="secondary" size="sm" onClick={() => void copy('url')} aria-label={t('settings:mcp.copyUrl')}>
                                {copied === 'url' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                            </Button>
                        </div>
                        {/* Claude reaches connectors from Anthropic's cloud: a LAN or http address cannot work. */}
                        {!endpoint.startsWith('https://') && (
                            <p className="mt-1.5 flex items-start gap-1.5 text-micro text-destructive">
                                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                {t('settings:mcp.notHttps')}
                            </p>
                        )}
                        <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-micro text-muted-foreground">
                            <li>{t('settings:mcp.step1')}</li>
                            <li>{t('settings:mcp.step2')}</li>
                            <li>{t('settings:mcp.step3')}</li>
                        </ol>

                        {info.apps?.length > 0 && (
                            <div className="mt-4">
                                <p className="text-micro font-semibold text-foreground">{t('settings:mcp.appsTitle')}</p>
                                <ul className="mt-1 space-y-2">
                                    {info.apps.map((app) => (
                                        <li key={app.id} className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-border px-3 py-2">
                                            <span className="min-w-0 text-micro text-foreground">
                                                <span className="font-medium">{app.client_name}</span> · {app.redirect_host}
                                                <span className="block text-muted-foreground">
                                                    {t('settings:mcp.appSince', { created: day(app.created_at), expires: day(app.expires_at) })}
                                                </span>
                                            </span>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => void disconnect(app.id)}
                                                disabled={busy}
                                                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                            >
                                                {t('settings:mcp.disconnect')}
                                            </Button>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {newToken && (
                            <div className="mt-4 space-y-2 rounded-input border border-border bg-surface-2 p-3">
                                <p className="text-micro font-semibold text-foreground">{t('settings:mcp.showOnce')}</p>
                                <div className="flex items-center gap-2">
                                    <code className="min-w-0 flex-1 select-all break-all rounded bg-card px-2 py-1.5 text-micro">{newToken}</code>
                                    <Button variant="secondary" size="sm" onClick={() => void copy('token')} aria-label={t('settings:mcp.copy')}>
                                        {copied === 'token' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                                    </Button>
                                </div>
                                <p className="text-micro text-muted-foreground">{t('settings:mcp.howTo')}</p>
                                <code className="block select-all break-all rounded bg-card px-2 py-1.5 text-micro">
                                    {`claude mcp add --transport http opencare ${endpoint} --header "Authorization: Bearer ${newToken}"`}
                                </code>
                            </div>
                        )}

                        <p className="mt-4 text-micro font-medium text-foreground">{t('settings:mcp.tokenIntro')}</p>
                        <p className="mt-1 text-micro text-muted-foreground">
                            {info.token
                                ? t('settings:mcp.tokenActive', { created: day(info.token.created_at), expires: day(info.token.expires_at) })
                                : t('settings:mcp.noToken', { days: info.days })}
                        </p>

                        {askPassword ? (
                            <form
                                className="mt-3 space-y-3"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    void create();
                                }}
                            >
                                <Input
                                    label={t('settings:mcp.password')}
                                    type="password"
                                    autoComplete="current-password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    autoFocus
                                />
                                <div className="flex flex-wrap gap-2">
                                    <Button type="submit" size="sm" disabled={busy || !password}>
                                        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
                                        {t('settings:mcp.confirm')}
                                    </Button>
                                    <Button type="button" variant="ghost" size="sm" onClick={() => setAskPassword(false)}>
                                        {t('settings:mcp.cancel')}
                                    </Button>
                                </div>
                            </form>
                        ) : (
                            <div className="mt-3 flex flex-wrap gap-2">
                                <Button size="sm" onClick={() => setAskPassword(true)} disabled={busy}>
                                    <KeyRound className="mr-2 h-4 w-4" />
                                    {info.token ? t('settings:mcp.regenerate') : t('settings:mcp.create')}
                                </Button>
                                {info.token && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => void revoke()}
                                        disabled={busy}
                                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                    >
                                        <Trash2 className="mr-2 h-4 w-4" />
                                        {t('settings:mcp.revoke')}
                                    </Button>
                                )}
                            </div>
                        )}

                        {error && (
                            <p className="mt-2 flex items-center gap-1 text-micro text-destructive">
                                <AlertCircle className="h-4 w-4" />
                                {error}
                            </p>
                        )}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
};

export default McpAccessCard;
