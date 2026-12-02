import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Bot } from 'lucide-react';
import { AuthShell } from '../components/auth/AuthShell';
import { Button, Input } from '../components/ui';
import { api } from '../lib/api';

interface ConsentInfo {
    client_name: string;
    redirect_host: string;
    access: 'read' | 'full';
}

/**
 * OAuth consent page of the MCP server (server/src/routes/oauth.ts): an AI app
 * such as Claude asks to reach the user's OpenCare data. The user signs in with
 * their email and password, then is sent back to the app with a one-time code.
 * Public page: it does not depend on a session in this browser.
 */
const OAuthAuthorize: React.FC = () => {
    const { t } = useTranslation(['auth', 'common']);
    const { search } = useLocation();
    const params = useMemo(() => Object.fromEntries(new URLSearchParams(search)), [search]);
    const [info, setInfo] = useState<ConsentInfo | null>(null);
    const [invalid, setInvalid] = useState(false);
    const [email, setEmail] = useState(() => {
        try {
            return JSON.parse(localStorage.getItem('user') || '{}').email ?? '';
        } catch {
            return '';
        }
    });
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [leaving, setLeaving] = useState(false);

    useEffect(() => {
        api.get<{ success: boolean; data: ConsentInfo }>(`/api/oauth/consent${search}`)
            .then((response) => setInfo(response.data))
            .catch(() => setInvalid(true));
    }, [search]);

    const allow = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const response = await api.post<{ success: boolean; data: { redirect: string } }>('/api/oauth/consent', { ...params, email, password });
            setLeaving(true);
            window.location.assign(response.data.redirect);
        } catch (err) {
            const message = err instanceof Error ? err.message : '';
            setError(message === 'Invalid credentials' ? t('auth:oauth.wrongCredentials') : message || t('auth:oauth.error'));
            setBusy(false);
        }
    };

    // Only reached once the server confirmed redirect_uri belongs to this client.
    const deny = () => {
        const back = new URL(params.redirect_uri);
        back.searchParams.set('error', 'access_denied');
        if (params.state) back.searchParams.set('state', params.state);
        setLeaving(true);
        window.location.assign(back.href);
    };

    if (invalid) {
        return (
            <AuthShell subtitle={t('auth:oauth.title')}>
                <div className="flex items-start gap-3 rounded-input border border-destructive/20 bg-destructive/10 p-4">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
                    <p className="text-body-sm text-foreground">{t('auth:oauth.invalid')}</p>
                </div>
            </AuthShell>
        );
    }

    if (!info) {
        return (
            <AuthShell subtitle={t('auth:oauth.title')}>
                <p className="text-center text-caption text-muted-foreground">{t('common:states.loading')}</p>
            </AuthShell>
        );
    }

    return (
        <AuthShell subtitle={t('auth:oauth.title')}>
            <form onSubmit={allow} className="space-y-5">
                <div className="flex items-start gap-3 rounded-input border border-border bg-primary-soft p-4">
                    <Bot className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                    <div className="space-y-1">
                        <p className="text-body-sm font-medium text-foreground">
                            {t(info.access === 'read' ? 'auth:oauth.askRead' : 'auth:oauth.askFull', { client: info.client_name })}
                        </p>
                        <p className="text-caption text-muted-foreground">
                            {t('auth:oauth.returnTo')} <strong className="text-foreground">{info.redirect_host}</strong>
                        </p>
                    </div>
                </div>
                <p className="flex items-start gap-1.5 text-caption text-muted-foreground">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {t('auth:oauth.privacy')}
                </p>
                <Input
                    label={t('auth:fields.email')}
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                />
                <Input
                    label={t('auth:fields.password')}
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoFocus
                />
                {error && (
                    <div className="rounded-input border border-destructive/20 bg-destructive/10 p-3">
                        <p className="text-center text-label-sm font-medium text-destructive">{error}</p>
                    </div>
                )}
                <Button type="submit" disabled={busy || leaving || !email || !password} className="h-12 w-full text-body-sm font-semibold" size="lg">
                    {busy || leaving ? t('common:states.loading') : t('auth:oauth.allow')}
                </Button>
                <Button type="button" variant="ghost" disabled={leaving} className="w-full" onClick={deny}>
                    {t('auth:oauth.deny')}
                </Button>
            </form>
        </AuthShell>
    );
};

export default OAuthAuthorize;
