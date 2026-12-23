'use client';

import {
  type AppearanceColors,
  type AppearanceSettings as Settings,
  appearanceVariables,
  BRANDING_ASSET_LIMITS,
  type BrandingAssetKind,
  COLOR_PRESETS,
  DEFAULT_APPEARANCE,
  detectColorPreset,
  HEX_COLOR,
  LOGIN_BACKGROUNDS,
  NO_COLORS,
  SIDEBAR_ACCENTS,
  SIDEBAR_WIDTHS,
} from '@mnm/shared-types';
import { ImageUp, LayoutDashboard, Moon, Sun, Trash2, Undo2, Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Appearance, errorKey } from '@/lib/api';
import { type AssetDraft, checkImage } from '@/lib/branding';
import { cn } from '@/lib/utils';
import { useAppearance } from './appearance-provider';
import { ConfirmDialog } from './confirm-dialog';
import { NexoraMark } from './logo';
import { useToast } from './toaster';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, StatusDot, Textarea } from './ui/primitives';
import { Switch } from './ui/switch';

const COLOR_FIELDS = ['primary', 'secondary', 'link', 'sidebarAccent', 'lightAccent', 'darkAccent'] as const satisfies readonly (keyof AppearanceColors)[];

function settingsOf(appearance: Appearance): Settings {
  const { branding, colors, sidebar, login } = appearance;
  return { branding, colors, sidebar, login };
}

function ColorField({ id, label, hint, value, onChange }: { id: string; label: string; hint?: string; value: string | null; onChange: (value: string | null) => void }) {
  const t = useTranslations('appearance');
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  const invalid = text !== '' && !HEX_COLOR.test(text);
  return (
    <Field label={label} hint={hint} error={invalid ? t('invalidColor') : null} htmlFor={id}>
      <div className="flex gap-2">
        <input type="color" aria-label={t('pickColor', { name: label })} value={value ?? '#6366F1'} onChange={(e) => onChange(e.target.value.toUpperCase())} className={cn("h-9 w-11 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1", !value && "opacity-40")} />
        <Input
          id={id}
          className="font-mono"
          placeholder={t('defaultColor')}
          value={text}
          maxLength={7}
          aria-invalid={invalid}
          onChange={(e) => {
            const next = e.target.value.trim();
            setText(next);
            if (next === '') onChange(null);
            else if (HEX_COLOR.test(next)) onChange(next.toUpperCase());
          }}
          onBlur={() => setText(value ?? '')}
        />
        {value && (
          <Button variant="ghost" size="icon" title={t('resetColor')} onClick={() => onChange(null)}>
            <Undo2 aria-hidden />
            <span className="sr-only">{t('resetColor')}</span>
          </Button>
        )}
      </div>
    </Field>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-4 rounded-lg border p-3 text-sm font-medium">
      {label}
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

/** Settings → Appearance: everything is previewed locally and only stored with "Save changes". */
export function AppearanceSettings() {
  const t = useTranslations('appearance');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const toast = useToast();
  const router = useRouter();
  const { appearance, setAppearance } = useAppearance();
  const [draft, setDraft] = useState<Settings>(() => settingsOf(appearance));
  const [network, setNetwork] = useState(appearance.network ?? { name: '', description: '' });
  const [files, setFiles] = useState<AssetDraft>({});
  const [busy, setBusy] = useState(false);
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('light');

  // Object URLs of chosen files, revoked when they are replaced.
  const urls = useMemo(() => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f ? URL.createObjectURL(f) : null])) as Partial<Record<BrandingAssetKind, string | null>>, [files]);
  useEffect(() => () => Object.values(urls).forEach((u) => u && URL.revokeObjectURL(u)), [urls]);
  const image = (kind: BrandingAssetKind): string | undefined => (kind in urls ? (urls[kind] ?? undefined) : appearance.assets[kind]);

  const savedNetwork = appearance.network ?? { name: '', description: '' };
  const networkChanged = JSON.stringify(network) !== JSON.stringify(savedNetwork);
  const dirty = networkChanged || Object.keys(files).length > 0 || JSON.stringify(draft) !== JSON.stringify(settingsOf(appearance));
  const patch = <K extends keyof Settings>(key: K, value: Partial<Settings[K]>) => setDraft((d) => ({ ...d, [key]: { ...d[key], ...value } }));
  const preset = detectColorPreset(draft.colors);

  function reset(next: Appearance) {
    setDraft(settingsOf(next));
    setNetwork(next.network ?? { name: '', description: '' });
    setFiles({});
  }

  async function save() {
    setBusy(true);
    try {
      let next = await api<Appearance>('/appearance', { method: 'PUT', body: { settings: draft, ...(networkChanged ? { network } : {}) } });
      const remaining = { ...files };
      for (const [kind, file] of Object.entries(files) as [BrandingAssetKind, File | null][]) {
        next = await api<Appearance>(`/appearance/assets/${kind}`, file ? { method: 'PUT', file } : { method: 'DELETE' });
        delete remaining[kind];
        // A later upload may fail: what is stored already is not sent again.
        setFiles({ ...remaining });
      }
      setAppearance(next);
      reset(next);
      toast(t('saved'));
      setTimeout(() => router.refresh(), 1_500);
    } catch (err) {
      toast(err instanceof ApiError && err.code === 'IMAGE_TOO_LARGE' ? t('imageTooLarge') : err instanceof ApiError && err.code === 'INVALID_IMAGE' ? t('imageInvalid') : te(errorKey(err)), 'error');
    } finally {
      setBusy(false);
    }
  }

  function chooseFile(kind: BrandingAssetKind, file: File | null) {
    const problem = file ? checkImage(kind, file) : null;
    if (problem) return toast(t(problem), 'error');
    setFiles((f) => {
      const next = { ...f, [kind]: file };
      // Removing an image that is not stored just discards the choice.
      if (!file && !appearance.assets[kind]) delete next[kind];
      return next;
    });
  }

  const asset = (kind: BrandingAssetKind) => {
    const src = image(kind);
    return (
      <div key={kind} className="flex items-center gap-3 rounded-lg border p-3">
        <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted">
          {src ? <img src={src} alt="" className="size-full object-contain" /> : <ImageUp className="size-5 text-muted-foreground" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1 text-sm">
          <div className="font-medium">{t(`assets.${kind}`)}</div>
          <div className="text-xs text-muted-foreground">{t(`assetHints.${kind}`, { size: Math.round(BRANDING_ASSET_LIMITS[kind] / 1024) })}</div>
        </div>
        <label className="cursor-pointer rounded-md border border-input px-3 py-1.5 text-xs font-medium hover:bg-accent focus-within:ring-2 focus-within:ring-ring">
          {t('chooseImage')}
          <input
            type="file"
            className="sr-only"
            aria-label={`${t('chooseImage')}: ${t(`assets.${kind}`)}`}
            accept={kind === 'favicon' ? 'image/png,image/webp,image/gif,image/jpeg,image/x-icon,.ico' : 'image/png,image/webp,image/gif,image/jpeg'}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) chooseFile(kind, file);
            }}
          />
        </label>
        {src && (
          <Button variant="ghost" size="icon" title={t('removeImage')} onClick={() => chooseFile(kind, null)}>
            <Trash2 aria-hidden />
            <span className="sr-only">{`${t('removeImage')}: ${t(`assets.${kind}`)}`}</span>
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="grid min-w-0 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('branding')}</CardTitle>
            <CardDescription>{t('brandingDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('appName')} hint={t('appNameHint')} htmlFor="a-name">
                <Input id="a-name" maxLength={48} placeholder={tc('appName')} value={draft.branding.appName} onChange={(e) => patch('branding', { appName: e.target.value })} />
              </Field>
              <Field label={t('pageTitle')} hint={t('pageTitleHint')} htmlFor="a-title">
                <Input id="a-title" maxLength={80} value={draft.branding.pageTitle} onChange={(e) => patch('branding', { pageTitle: e.target.value })} />
              </Field>
              <Field label={t('networkName')} htmlFor="a-network">
                <Input id="a-network" maxLength={64} required value={network.name} onChange={(e) => setNetwork({ ...network, name: e.target.value })} />
              </Field>
              <Field label={t('footerText')} htmlFor="a-footer">
                <Input id="a-footer" maxLength={200} value={draft.branding.footerText} onChange={(e) => patch('branding', { footerText: e.target.value })} />
              </Field>
            </div>
            <Field label={t('networkDescription')} htmlFor="a-description">
              <Textarea id="a-description" maxLength={500} value={network.description} onChange={(e) => setNetwork({ ...network, description: e.target.value })} />
            </Field>
            <div className="grid gap-3 lg:grid-cols-2">{(['logo', 'sidebar-logo', 'favicon', 'login-logo'] as const).map(asset)}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('colors')}</CardTitle>
            <CardDescription>{t('colorsDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <Field label={t('preset')} hint={t('presetHint')} htmlFor="a-preset">
              <Select id="a-preset" value={preset} onChange={(e) => e.target.value !== 'CUSTOM' && setDraft((d) => ({ ...d, colors: { ...COLOR_PRESETS[e.target.value as keyof typeof COLOR_PRESETS] } }))}>
                {(Object.keys(COLOR_PRESETS) as (keyof typeof COLOR_PRESETS)[]).map((p) => (
                  <option key={p} value={p}>
                    {t(`presets.${p}`)}
                  </option>
                ))}
                <option value="CUSTOM" disabled={preset !== 'CUSTOM'}>
                  {t('presets.CUSTOM')}
                </option>
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              {COLOR_FIELDS.map((key) => (
                <ColorField key={key} id={`c-${key}`} label={t(`color.${key}`)} hint={t(`colorHint.${key}`)} value={draft.colors[key]} onChange={(value) => patch('colors', { [key]: value })} />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('contrastHint')}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('sidebar')}</CardTitle>
            <CardDescription>{t('sidebarDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('sidebarWidth')} htmlFor="s-width">
                <Select id="s-width" value={draft.sidebar.width} onChange={(e) => patch('sidebar', { width: e.target.value as Settings['sidebar']['width'] })}>
                  {SIDEBAR_WIDTHS.map((w) => (
                    <option key={w} value={w}>
                      {t(`widths.${w}`)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('sidebarAccent')} htmlFor="s-accent">
                <Select id="s-accent" value={draft.sidebar.accent} onChange={(e) => patch('sidebar', { accent: e.target.value as Settings['sidebar']['accent'] })}>
                  {SIDEBAR_ACCENTS.map((a) => (
                    <option key={a} value={a}>
                      {t(`accents.${a}`)}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {(['compact', 'grouped', 'collapsedByDefault', 'showVersion', 'showLogo'] as const).map((key) => (
                <Toggle key={key} label={t(`sidebarOptions.${key}`)} checked={draft.sidebar[key]} onChange={(value) => patch('sidebar', { [key]: value })} />
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('login')}</CardTitle>
            <CardDescription>{t('loginDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('welcomeTitle')} hint={t('welcomeTitleHint')} htmlFor="l-title">
                <Input id="l-title" maxLength={80} value={draft.login.welcomeTitle} onChange={(e) => patch('login', { welcomeTitle: e.target.value })} />
              </Field>
              <Field label={t('loginText')} htmlFor="l-text">
                <Input id="l-text" maxLength={300} value={draft.login.description} onChange={(e) => patch('login', { description: e.target.value })} />
              </Field>
              <Field label={t('background')} htmlFor="l-background">
                <Select id="l-background" value={draft.login.background} onChange={(e) => patch('login', { background: e.target.value as Settings['login']['background'] })}>
                  {LOGIN_BACKGROUNDS.map((b) => (
                    <option key={b} value={b}>
                      {t(`backgrounds.${b}`)}
                    </option>
                  ))}
                </Select>
              </Field>
              <ColorField id="l-accent" label={t('loginAccent')} hint={t('loginAccentHint')} value={draft.login.accent} onChange={(accent) => patch('login', { accent })} />
              {draft.login.background === 'GRADIENT' && (
                <>
                  <ColorField id="l-from" label={t('gradientFrom')} value={draft.login.gradientFrom} onChange={(gradientFrom) => patch('login', { gradientFrom })} />
                  <ColorField id="l-to" label={t('gradientTo')} value={draft.login.gradientTo} onChange={(gradientTo) => patch('login', { gradientTo })} />
                </>
              )}
            </div>
            {draft.login.background === 'IMAGE' && asset('login-background')}
          </CardContent>
        </Card>
      </div>

      <div className="grid min-w-0 gap-4 xl:sticky xl:top-20">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{t('preview')}</CardTitle>
            <div className="flex gap-1" role="group" aria-label={t('preview')}>
              {(['light', 'dark'] as const).map((theme) => (
                <Button key={theme} size="sm" variant={previewTheme === theme ? 'secondary' : 'ghost'} aria-pressed={previewTheme === theme} onClick={() => setPreviewTheme(theme)}>
                  {theme === 'light' ? <Sun aria-hidden /> : <Moon aria-hidden />} {t(`previewThemes.${theme}`)}
                </Button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <Preview settings={draft} network={network} theme={previewTheme} image={image} />
          </CardContent>
        </Card>
        {dirty && <Alert>{t('unsaved')}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={!dirty || busy} onClick={() => reset(appearance)}>
            {t('cancelChanges')}
          </Button>
          <Button disabled={!dirty || busy || !network.name.trim()} onClick={() => void save()}>
            {busy ? tc('saving') : t('saveChanges')}
          </Button>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>{t('resetTitle')}</CardTitle>
            <CardDescription>{t('resetDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <ConfirmDialog
              trigger={
                <Button variant="outline" size="sm">
                  {t('resetBranding')}
                </Button>
              }
              title={t('resetBranding')}
              description={t('resetBrandingHint')}
              confirmLabel={t('resetApply')}
              onConfirm={() => {
                setDraft((d) => ({ ...d, branding: DEFAULT_APPEARANCE.branding, login: DEFAULT_APPEARANCE.login }));
                setFiles(Object.fromEntries(Object.keys(appearance.assets).map((k) => [k, null])));
              }}
            />
            <ConfirmDialog
              trigger={
                <Button variant="outline" size="sm">
                  {t('resetTheme')}
                </Button>
              }
              title={t('resetTheme')}
              description={t('resetThemeHint')}
              confirmLabel={t('resetApply')}
              onConfirm={() => setDraft((d) => ({ ...d, colors: NO_COLORS, sidebar: DEFAULT_APPEARANCE.sidebar }))}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** Miniature dashboard and login page with the draft's colours; the theme is independent of the page around it. */
function Preview({ settings, network, theme, image }: { settings: Settings; network: { name: string; description: string }; theme: 'light' | 'dark'; image: (kind: BrandingAssetKind) => string | undefined }) {
  const t = useTranslations();
  const { branding, colors, sidebar, login } = settings;
  const name = branding.appName || t('common.appName');
  const scope = cn(theme === 'dark' ? 'dark' : 'theme-light', 'overflow-hidden rounded-lg border bg-background text-foreground');
  const logo = (src: string | undefined, className: string) =>
    src ? <img src={src} alt="" className={cn('object-contain', className)} /> : <NexoraMark className={className} />;
  const loginBackground = login.background === 'IMAGE' ? image('login-background') : undefined;
  const loginStyle: CSSProperties = {
    ...appearanceVariables({ ...colors, ...(login.accent ? { ...NO_COLORS, primary: login.accent } : {}) }, theme),
    ...(loginBackground
      ? { backgroundImage: `url("${loginBackground}")` }
      : login.background === 'GRADIENT' && login.gradientFrom && login.gradientTo
        ? { backgroundImage: `linear-gradient(135deg, ${login.gradientFrom}, ${login.gradientTo})` }
        : {}),
  };
  const active = { BAR: 'bg-accent before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:bg-sidebar-accent', FILL: 'bg-sidebar-accent text-sidebar-accent-foreground', SUBTLE: 'bg-sidebar-accent/15' }[sidebar.accent];
  return (
    <div className="grid gap-4 text-xs">
      <div className={scope} style={appearanceVariables(colors, theme) as CSSProperties} data-testid="preview-dashboard">
        <div className="flex h-52">
          <div className={cn('flex shrink-0 flex-col border-r bg-sidebar p-2', sidebar.collapsedByDefault ? 'w-11' : { NARROW: 'w-28', DEFAULT: 'w-32', WIDE: 'w-36' }[sidebar.width])}>
            <div className="flex items-center gap-2 pb-2">
              {(sidebar.showLogo || sidebar.collapsedByDefault) && logo(image('sidebar-logo') ?? image('logo'), 'size-6 shrink-0')}
              {!sidebar.collapsedByDefault && <span className="truncate font-semibold">{name}</span>}
            </div>
            <div className={cn('relative flex items-center gap-2 rounded px-2 font-medium', sidebar.compact ? 'py-1' : 'py-1.5', active)}>
              <LayoutDashboard className="size-3 shrink-0" aria-hidden />
              {!sidebar.collapsedByDefault && <span className="truncate">{t('nav.dashboard')}</span>}
            </div>
            {sidebar.grouped && !sidebar.collapsedByDefault && <div className="px-2 pt-2 text-[9px] uppercase text-muted-foreground">{t('nav.groups.players')}</div>}
            <div className={cn('flex items-center gap-2 rounded px-2 text-muted-foreground', sidebar.compact ? 'py-1' : 'py-1.5')}>
              <Users className="size-3 shrink-0" aria-hidden />
              {!sidebar.collapsedByDefault && <span className="truncate">{t('nav.players')}</span>}
            </div>
            {sidebar.showVersion && !sidebar.collapsedByDefault && <div className="mt-auto truncate text-[10px] text-muted-foreground">{t('common.version', { version: '1.x' })}</div>}
          </div>
          <div className="min-w-0 flex-1 p-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold">{t('nav.dashboard')}</span>
              <Badge>
                <StatusDot state="up" /> {t('common.online')}
              </Badge>
            </div>
            <div className="mt-2 rounded-md border bg-card p-2">
              <div className="flex justify-between text-muted-foreground">
                {t('dashboard.onlinePlayers')} <Users className="size-3 text-secondary-accent" aria-hidden />
              </div>
              <div className="mt-2 flex h-8 items-end gap-1" aria-hidden>
                {[40, 65, 50, 90, 70, 100, 80].map((h, i) => (
                  <span key={i} className={cn('w-3 rounded-t', i % 2 ? 'bg-secondary-accent' : 'bg-primary')} style={{ height: `${h}%` }} />
                ))}
              </div>
            </div>
            <div className="mt-3 flex items-center gap-3">
              <span className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground">{t('common.save')}</span>
              <span className="text-link underline">{t('appearance.previewLink')}</span>
            </div>
            {branding.footerText && <p className="mt-3 truncate text-[10px] text-muted-foreground">{branding.footerText}</p>}
          </div>
        </div>
      </div>
      <div className={cn(scope, 'p-4', loginStyle.backgroundImage ? 'bg-cover bg-center' : 'bg-blocks')} style={loginStyle} data-testid="preview-login">
        <div className="mx-auto grid max-w-48 justify-items-center gap-2 rounded-lg border bg-card p-3 text-center">
          {logo(image('login-logo') ?? image('logo'), 'size-7')}
          <span className="font-semibold">{login.welcomeTitle || network.name || name}</span>
          <span className="line-clamp-2 text-[10px] text-muted-foreground">{login.description || t('auth.subtitle')}</span>
          <span className="h-5 w-full rounded border border-input bg-background" />
          <span className="w-full rounded bg-primary py-1 font-medium text-primary-foreground">{t('auth.submit')}</span>
        </div>
      </div>
    </div>
  );
}
