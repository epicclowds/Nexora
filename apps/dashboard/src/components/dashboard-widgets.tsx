'use client';

import { DASHBOARD_PANELS, DASHBOARD_TILES, type DashboardLayout, type DashboardWidget, LAYOUT_DENSITIES, PERMISSIONS } from '@mnm/shared-types';
import { ArrowDown, ArrowUp, LayoutGrid } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { api, type DashboardLayoutState, errorKey, type Page, type Punishment, type ServerInfo } from '@/lib/api';
import { moveWidget, toggleWidget } from '@/lib/layout';
import type { AntiCheatEvent } from './anticheat-events';
import { useAuth } from './auth-provider';
import { useLiveRefresh } from './realtime-provider';
import { useToast } from './toaster';
import { Dialog, DialogContent, DialogTrigger } from './ui/dialog';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Select, Skeleton } from './ui/primitives';
import { Switch } from './ui/switch';

/** Data permission of a widget: widgets a user may not see are never shown, whatever the layout says. */
export const WIDGET_PERMISSION: Partial<Record<DashboardWidget, string>> = {
  servers: PERMISSIONS.SERVERS_VIEW,
  'network-performance': PERMISSIONS.SERVERS_VIEW,
  'recent-activity': PERMISSIONS.AUDIT_VIEW,
  'recent-punishments': PERMISSIONS.PUNISHMENTS_HISTORY,
  'anticheat-events': PERMISSIONS.ANTICHEAT_VIEW,
};

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function useItems<T>(path: string, events: Parameters<typeof useLiveRefresh>[0]) {
  const [items, setItems] = useState<T[] | null>(null);
  const load = useCallback(() => void api<Page<T>>(path).then((p) => setItems(p.items)).catch(() => setItems([])), [path]);
  useEffect(load, [load]);
  useLiveRefresh(events, load);
  return items;
}

export function RecentPunishments() {
  const t = useTranslations();
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const items = useItems<Punishment>('/punishments?page=1&pageSize=8', ['punishment.changed']);
  return (
    <Panel title={t('dashboard.widgets.recent-punishments')}>
      {!items ? (
        <Skeleton className="h-24" />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('dashboard.punishmentsEmpty')}</p>
      ) : (
        <ul className="grid gap-3">
          {items.map((p) => (
            <li key={p.id} className="flex items-start justify-between gap-3 text-sm">
              <Link href={`/moderation/${p.id}`} className="min-w-0 hover:underline">
                <span className="block truncate font-medium">{p.target.username}</span>
                <span className="block truncate text-xs text-muted-foreground">{p.reason}</span>
              </Link>
              <span className="shrink-0 text-right">
                <Badge variant="muted">{t(`moderation.types.${p.type}`)}</Badge>
                <time className="mt-1 block text-xs text-muted-foreground" dateTime={p.createdAt}>
                  {format.relativeTime(new Date(p.createdAt), now)}
                </time>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function RecentAntiCheat() {
  const t = useTranslations();
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const items = useItems<AntiCheatEvent>('/anticheat/events?page=1&pageSize=8', ['anticheat.event']);
  return (
    <Panel title={t('dashboard.widgets.anticheat-events')}>
      {!items ? (
        <Skeleton className="h-24" />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('anticheat.empty')}</p>
      ) : (
        <ul className="grid gap-3">
          {items.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-3 text-sm">
              <Link href={`/players/${e.player.uuid}?tab=moderation`} className="min-w-0 hover:underline">
                <span className="block truncate font-medium">{e.player.username}</span>
                <span className="block truncate text-xs text-muted-foreground">{`${e.provider} · ${e.cheatType}`}</span>
              </Link>
              <time className="shrink-0 text-xs text-muted-foreground" dateTime={e.createdAt}>
                {format.relativeTime(new Date(e.createdAt), now)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Reported figures of the online servers; a server without figures is not estimated. */
export function NetworkPerformance({ servers }: { servers: ServerInfo[] }) {
  const t = useTranslations('dashboard');
  const format = useFormatter();
  const online = servers.filter((s) => s.status === 'ONLINE' && s.tps !== null).sort((a, b) => (a.tps ?? 0) - (b.tps ?? 0));
  return (
    <Panel title={t('widgets.network-performance')}>
      {online.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('performanceEmpty')}</p>
      ) : (
        <ul className="grid gap-3">
          {online.slice(0, 8).map((s) => {
            const tps = Math.min(20, s.tps!);
            return (
              <li key={s.id} className="text-sm">
                <div className="flex justify-between gap-3">
                  <span className="truncate">{s.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {t('performance', { tps: format.number(tps, { maximumFractionDigits: 1 }), mspt: s.mspt === null ? '–' : format.number(s.mspt, { maximumFractionDigits: 1 }) })}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div className={tps >= 18 ? 'h-full bg-success' : tps >= 14 ? 'h-full bg-gold' : 'h-full bg-destructive'} style={{ width: `${(tps / 20) * 100}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** Personal layout; administrators can also store it as the network default. */
export function CustomizeDashboard({ state, onChange }: { state: DashboardLayoutState; onChange: (state: DashboardLayoutState) => void }) {
  const t = useTranslations('dashboard');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const toast = useToast();
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DashboardLayout>(state.layout);
  const [busy, setBusy] = useState(false);

  async function run(request: Promise<DashboardLayoutState>) {
    setBusy(true);
    try {
      onChange(await request);
      setOpen(false);
      toast(t('layoutSaved'));
    } catch (err) {
      toast(te(errorKey(err)), 'error');
    } finally {
      setBusy(false);
    }
  }

  const area = (label: string, ids: readonly string[]) => {
    const widgets = draft.widgets.filter((w) => ids.includes(w.id) && (!WIDGET_PERMISSION[w.id] || can(WIDGET_PERMISSION[w.id]!)));
    return (
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</legend>
        {widgets.map((w, i) => {
          const name = t(`widgets.${w.id}`);
          return (
            <div key={w.id} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <Button variant="ghost" size="icon" className="size-7" disabled={i === 0} title={t('moveUp', { name })} onClick={() => setDraft((d) => moveWidget(d, w.id, -1))}>
                <ArrowUp aria-hidden />
                <span className="sr-only">{t('moveUp', { name })}</span>
              </Button>
              <Button variant="ghost" size="icon" className="size-7" disabled={i === widgets.length - 1} title={t('moveDown', { name })} onClick={() => setDraft((d) => moveWidget(d, w.id, 1))}>
                <ArrowDown aria-hidden />
                <span className="sr-only">{t('moveDown', { name })}</span>
              </Button>
              <Switch aria-label={name} checked={w.visible} onCheckedChange={(visible) => setDraft((d) => toggleWidget(d, w.id, visible))} />
            </div>
          );
        })}
      </fieldset>
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(state.layout);
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <LayoutGrid aria-hidden /> {t('customize')}
        </Button>
      </DialogTrigger>
      <DialogContent title={t('customizeTitle')} description={state.personal ? t('customizePersonal') : t('customizeDefault')} closeLabel={tc('close')} className="max-h-[90dvh] overflow-y-auto">
        <Field label={t('density')} htmlFor="layout-density">
          <Select id="layout-density" value={draft.density} onChange={(e) => setDraft((d) => ({ ...d, density: e.target.value as DashboardLayout['density'] }))}>
            {LAYOUT_DENSITIES.map((d) => (
              <option key={d} value={d}>
                {t(`densities.${d}`)}
              </option>
            ))}
          </Select>
        </Field>
        {area(t('figures'), DASHBOARD_TILES)}
        {area(t('panels'), DASHBOARD_PANELS)}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" className="mr-auto" disabled={busy || !state.personal} onClick={() => void run(api('/dashboard/layout', { method: 'DELETE' }))}>
            {t('restoreLayout')}
          </Button>
          {can(PERMISSIONS.DASHBOARD_MANAGE) && (
            <Button variant="outline" disabled={busy} title={t('saveDefaultHint')} onClick={() => void run(api('/dashboard/layout/default', { method: 'PUT', body: draft }))}>
              {t('saveDefault')}
            </Button>
          )}
          <Button disabled={busy} onClick={() => void run(api('/dashboard/layout', { method: 'PUT', body: draft }))}>
            {t('saveLayout')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
