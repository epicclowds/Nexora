'use client';

import { appearanceCss, NO_COLORS } from '@mnm/shared-types';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, Suspense, useEffect, useState } from 'react';
import { useAppearance, useBrand } from '@/components/appearance-provider';
import { Logo } from '@/components/logo';
import { LanguageSwitcher, ThemeToggle } from '@/components/preference-controls';
import { Alert, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input } from '@/components/ui/primitives';
import { api, ApiError, errorKey, type SetupStatus } from '@/lib/api';
import { cn } from '@/lib/utils';

function LoginForm() {
  const t = useTranslations();
  const router = useRouter();
  const params = useSearchParams();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { appearance } = useAppearance();
  const brand = useBrand();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [registration, setRegistration] = useState(false);

  useEffect(() => {
    api<{ enabled: boolean }>('/auth/registration')
      .then((r) => setRegistration(r.enabled))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    api<SetupStatus>('/setup/status')
      .then((s) => {
        if (!s.initialized) router.replace('/setup');
      })
      .catch(() => undefined);
  }, [router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (challenge) {
        await api('/auth/login/2fa', { method: 'POST', body: { challenge, code: code.trim() } });
      } else {
        const result = await api<{ twoFactorRequired?: boolean; challenge?: string }>('/auth/login', { method: 'POST', body: { identifier, password } });
        if (result.twoFactorRequired && result.challenge) {
          setChallenge(result.challenge);
          setPassword('');
          setBusy(false);
          return;
        }
      }
      const next = params.get('next');
      // Only allow same-site relative redirects.
      router.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : '/');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TWO_FACTOR_CHALLENGE_EXPIRED') {
        setChallenge(null);
        setCode('');
        setError(t('auth.twoFactorExpired'));
      } else if (err instanceof ApiError && err.code === 'INVALID_TWO_FACTOR_CODE') setError(t('auth.twoFactorInvalid'));
      else if (err instanceof ApiError && err.status === 401) setError(t('auth.invalidCredentials'));
      else if (err instanceof ApiError && err.status === 429) setError(t('auth.rateLimited'));
      else setError(t(`errors.${errorKey(err)}`));
      setBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="items-center text-center">
        <Logo kind="login-logo" className="mb-2 size-12" />
        <CardTitle className="text-xl">{appearance.login.welcomeTitle || (appearance.network?.name ?? brand.name)}</CardTitle>
        <CardDescription>{appearance.login.description || t('auth.subtitle')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          {error && <Alert variant="destructive">{error}</Alert>}
          {params.get('registered') && !error && <Alert variant="success">{t('register.done')}</Alert>}
          {challenge ? (
            <Field label={t('auth.twoFactorCode')} hint={t('auth.twoFactorHint')} htmlFor="code">
              <Input
                id="code"
                autoComplete="one-time-code"
                inputMode="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={16}
                required
                autoFocus
              />
            </Field>
          ) : (
            <>
              <Field label={t('auth.identifier')} htmlFor="identifier">
                <Input id="identifier" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} required autoFocus />
              </Field>
              <Field label={t('auth.password')} htmlFor="password">
                <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </Field>
            </>
          )}
          <Button type="submit" disabled={busy || (challenge ? code.trim().length < 6 : !identifier || !password)} className="w-full">
            {busy ? t('auth.submitting') : t('auth.submit')}
          </Button>
          {challenge && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setChallenge(null);
                setCode('');
                setError(null);
              }}
            >
              {t('auth.twoFactorBack')}
            </Button>
          )}
          {registration && !challenge && (
            <a href="/register" className="text-center text-sm text-muted-foreground hover:text-foreground">
              {t('register.fromLogin')}
            </a>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

export default function LoginPage() {
  const { appearance } = useAppearance();
  const { login, assets, branding } = appearance;
  const image = login.background === 'IMAGE' ? assets['login-background'] : undefined;
  const gradient = login.background === 'GRADIENT' && login.gradientFrom && login.gradientTo ? `linear-gradient(135deg, ${login.gradientFrom}, ${login.gradientTo})` : undefined;
  const css = login.accent ? appearanceCss({ ...NO_COLORS, primary: login.accent }, 'login-theme') : '';
  return (
    <div
      className={cn('login-theme flex min-h-dvh flex-col', image || gradient ? 'bg-cover bg-center' : 'bg-blocks')}
      style={image ? { backgroundImage: `url("${image}")` } : gradient ? { backgroundImage: gradient } : undefined}
    >
      {css && <style>{css}</style>}
      <div className="flex justify-end gap-2 p-4">
        <LanguageSwitcher persist={false} />
        <div className="rounded-md bg-background">
          <ThemeToggle persist={false} />
        </div>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-4">
        <Suspense>
          <LoginForm />
        </Suspense>
        {branding.footerText && <p className="max-w-sm rounded-md bg-background/85 px-3 py-1.5 text-center text-xs text-muted-foreground">{branding.footerText}</p>}
      </div>
    </div>
  );
}
