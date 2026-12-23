'use client';

import { DEFAULT_DASHBOARD_LAYOUT, type DashboardWidget } from '@mnm/shared-types';
import { Ban, Gamepad2, LogIn, MicOff, ShieldAlert, Trophy, UserPlus, Users } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { CustomizeDashboard, NetworkPerformance, RecentAntiCheat, RecentPunishments, WIDGET_PERMISSION } from '@/components/dashboard-widgets';
import { useLiveRefresh } from '@/components/realtime-provider';
import { ServerCard } from '@/components/server-card';
import { Alert, Button, buttonVariants, Card, CardContent, CardHeader, CardTitle, Skeleton } from '@/components/ui/primitives';
import { api, type DashboardLayoutState, type DashboardSummary, errorKey } from '@/lib/api';
import { isTile } from '@/lib/layout';
import { cn } from '@/lib/utils';

function Stat({ label, value, icon: Icon, hint, compact }: { label: string; value: string; icon: typeof Users; hint?: string; compact: boolean }) {
  return (
    <Card className={compact ? 'p-3' : 'p-4'}>
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        {label}
        <Icon className="size-4 text-secondary-accent" aria-hidden />
      </div>
      <div className={cn('font-semibold tabular-nums', compact ? 'mt-1 text-xl' : 'mt-2 text-3xl')}>{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </Card>
  );
}

export default function DashboardPage() {
  const t = useTranslations();
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<DashboardLayoutState | null>(null);
  const { can } = useAuth();

  const load = useCallback(async () => {
    try {
      setData(await api<DashboardSummary>('/dashboard/summary'));
      setError(null);
    } catch (err) {
      setError(t(`errors.${errorKey(err)}`));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api<DashboardLayoutState>('/dashboard/layout')
      .then(setLayout)
      // The figures matter more than their order.
      .catch(() => setLayout({ layout: DEFAULT_DASHBOARD_LAYOUT, networkDefault: DEFAULT_DASHBOARD_LAYOUT, personal: false }));
  }, []);
  // Server-Sent Events push changes; a slow poll covers counters without events (e.g. punishments).
  useLiveRefresh(['server.updated', 'server.removed', 'player.online', 'player.offline', 'punishment.changed', 'anticheat.event'], load, 60_000);

  const n = (v: number) => format.number(v);
  const compact = layout?.layout.density === 'COMPACT';
  // Permissions decide which data exists; the layout only orders and hides what is left.
  const shown = (layout?.layout.widgets ?? []).filter((w) => w.visible && (!WIDGET_PERMISSION[w.id] || can(WIDGET_PERMISSION[w.id]!))).map((w) => w.id);

  function tile(id: DashboardWidget, d: DashboardSummary) {
    const stat = (label: string, value: string, icon: typeof Users, hint?: string) => <Stat key={id} label={label} value={value} icon={icon} hint={hint} compact={compact} />;
    switch (id) {
      case 'online-players':
        return stat(t('dashboard.onlinePlayers'), n(d.onlinePlayers), Gamepad2);
      case 'total-players':
        return stat(t('dashboard.totalPlayers'), n(d.totalPlayers), Users);
      case 'new-players':
        return stat(t('dashboard.newPlayersToday'), n(d.newPlayersToday), UserPlus);
      case 'connections':
        return stat(t('dashboard.connectionsToday'), n(d.connectionsToday), LogIn);
      case 'player-record':
        return stat(t('dashboard.playerRecord'), d.playerRecord ? n(d.playerRecord.count) : '–', Trophy, d.playerRecord ? format.dateTime(new Date(d.playerRecord.at), { dateStyle: 'medium', timeStyle: 'short' }) : t('dashboard.notRecorded'));
      case 'active-bans':
        return stat(t('dashboard.activeBans'), n(d.activeBans), Ban);
      case 'active-mutes':
        return stat(t('dashboard.activeMutes'), n(d.activeMutes), MicOff);
      case 'anticheat-today':
        return stat(t('dashboard.anticheatToday'), n(d.anticheatToday), ShieldAlert);
      default:
        return null;
    }
  }

  function panel(id: DashboardWidget, data: DashboardSummary) {
    switch (id) {
      case 'servers':
        return data.servers && (
          <Card key={id} className="xl:col-span-2">
            <CardHeader>
              <CardTitle>{t('dashboard.servers')}</CardTitle>
            </CardHeader>
            <CardContent>
              {data.servers.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center">
                  <p className="font-medium">{t('dashboard.serversEmpty')}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{t('dashboard.serversEmptyHint')}</p>
                  <Link href="/settings" className={buttonVariants({ variant: 'outline', className: 'mt-4' })}>
                    {t('nav.settings')}
                  </Link>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {data.servers.map((s) => (
                    <ServerCard key={s.id} server={s} href={`/servers/${s.id}`} />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        );
      case 'recent-activity':
        return data.recentActivity && (
          <Card key={id}>
            <CardHeader>
              <CardTitle>{t('dashboard.recentActivity')}</CardTitle>
            </CardHeader>
            <CardContent>
              {data.recentActivity.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('dashboard.recentActivityEmpty')}</p>
              ) : (
                <ul className="grid gap-3">
                  {data.recentActivity.map((a) => (
                    <li key={a.id} className="flex items-start justify-between gap-3 text-sm">
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs">{a.action}</div>
                        <div className="truncate text-xs text-muted-foreground">{a.actorName}</div>
                      </div>
                      <time className="shrink-0 text-xs text-muted-foreground" dateTime={a.createdAt}>
                        {format.relativeTime(new Date(a.createdAt), now)}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        );
      case 'recent-punishments':
        return <RecentPunishments key={id} />;
      case 'anticheat-events':
        return <RecentAntiCheat key={id} />;
      case 'network-performance':
        return data.servers && <NetworkPerformance key={id} servers={data.servers} />;
      default:
        return null;
    }
  }

  const tiles = shown.filter(isTile);
  const panels = shown.filter((id) => !isTile(id));
  return (
    <>
      <PageHeader title={t('dashboard.title')} subtitle={t('dashboard.subtitle')} actions={layout && <CustomizeDashboard state={layout} onChange={setLayout} />} />
      {error && (
        <Alert variant="destructive" className="mb-4 flex items-center justify-between">
          {error}
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {t('common.retry')}
          </Button>
        </Alert>
      )}

      {!data || !layout ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t('dashboard.noWidgets')}</p>
      ) : (
        <div className={compact ? 'grid gap-4' : 'grid gap-6'}>
          {tiles.length > 0 && <div className={cn('grid sm:grid-cols-2 xl:grid-cols-4', compact ? 'grid-cols-2 gap-2' : 'gap-4')}>{tiles.map((id) => tile(id, data))}</div>}
          {panels.length > 0 && <div className={cn('grid items-start xl:grid-cols-3 [&>*]:min-w-0', compact ? 'gap-3' : 'gap-6')}>{panels.map((id) => panel(id, data))}</div>}
        </div>
      )}
    </>
  );
}
