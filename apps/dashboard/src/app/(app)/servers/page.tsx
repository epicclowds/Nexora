'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/app-shell';
import { useLiveRefresh } from '@/components/realtime-provider';
import { PluginVersionAlert } from '@/components/plugin-version';
import { ServerUpdatesAlert } from '@/components/updates-panel';
import { ServerCard } from '@/components/server-card';
import { GroupCard, InstanceTable } from '@/components/server-groups';
import { Alert, Button, buttonVariants, Skeleton } from '@/components/ui/primitives';
import { api, errorKey, type ServerGroup, type ServerInfo } from '@/lib/api';
import { cn } from '@/lib/utils';

const VIEWS = ['all', 'groups', 'dynamic', 'static'] as const;
type View = (typeof VIEWS)[number];

export default function ServersPage() {
  return (
    <Suspense fallback={<Skeleton className="h-40" />}>
      <Servers />
    </Suspense>
  );
}

function Servers() {
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get('view') as View | null;
  const view: View = requested && VIEWS.includes(requested) ? requested : 'all';
  const [servers, setServers] = useState<ServerInfo[] | null>(null);
  const [groups, setGroups] = useState<ServerGroup[] | null>(null);
  const [ended, setEnded] = useState<ServerInfo[] | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, groupList] = await Promise.all([api<ServerInfo[]>('/servers'), api<ServerGroup[]>('/cloud/groups').catch(() => [])]);
      setServers(list);
      setGroups(groupList);
      setError(null);
    } catch (err) {
      setError(t(`errors.${errorKey(err)}`));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (view === 'dynamic' && showEnded && !ended) {
      api<ServerInfo[]>('/cloud/instances?state=ended')
        .then(setEnded)
        .catch((err) => setError(t(`errors.${errorKey(err)}`)));
    }
  }, [view, showEnded, ended, t]);
  useLiveRefresh(['server.updated', 'server.removed', 'player.online', 'player.offline'], load);

  const dynamic = servers?.filter((s) => s.dynamic) ?? [];
  const statics = servers?.filter((s) => !s.dynamic) ?? [];
  const shown = view === 'static' ? statics : view === 'dynamic' ? dynamic : (servers ?? []);

  return (
    <>
      <PageHeader title={t('servers.title')} subtitle={t('servers.subtitle')} />
      <nav aria-label={t('servers.title')} className="mb-6 flex gap-1 overflow-x-auto border-b [scrollbar-width:none]">
        {VIEWS.map((key) => (
          <button
            key={key}
            type="button"
            aria-current={view === key ? 'page' : undefined}
            onClick={() => router.replace(`${pathname}${key === 'all' ? '' : `?view=${key}`}`, { scroll: false })}
            className={cn(
              '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground',
              view === key ? 'border-primary font-medium text-foreground' : 'border-transparent',
            )}
          >
            {t(`cloud.views.${key}`)}
            {servers && key !== 'all' && <span className="ml-1.5 text-xs">{key === 'groups' ? (groups?.length ?? 0) : key === 'dynamic' ? dynamic.length : statics.length}</span>}
          </button>
        ))}
      </nav>
      {error && <Alert variant="destructive">{error}</Alert>}
      {!servers && !error && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      )}
      {servers && servers.length === 0 && view === 'all' && (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <p className="font-medium">{t('dashboard.serversEmpty')}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t('dashboard.serversEmptyHint')}</p>
          <Link href="/settings?section=minecraft" className={buttonVariants({ variant: 'outline', className: 'mt-4' })}>
            {t('nav.settings')}
          </Link>
        </div>
      )}
      {servers && <PluginVersionAlert servers={servers} />}
      <ServerUpdatesAlert />

      {view === 'groups' && groups && (
        <div className="grid gap-4">
          {groups.length === 0 && (
            <div className="rounded-lg border border-dashed p-10 text-center">
              <p className="font-medium">{t('cloud.noGroups')}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t('cloud.noGroupsHint')}</p>
              <Link href="/settings?section=minecraft" className={buttonVariants({ variant: 'outline', className: 'mt-4' })}>
                {t('cloud.templatesTitle')}
              </Link>
            </div>
          )}
          {groups.map((g) => (
            <GroupCard key={g.id} group={g} />
          ))}
        </div>
      )}

      {view !== 'groups' && servers && shown.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((s) => (
            <ServerCard key={s.id} server={s} href={`/servers/${s.id}`} />
          ))}
        </div>
      )}
      {view !== 'groups' && view !== 'all' && servers && shown.length === 0 && (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{view === 'dynamic' ? t('cloud.noDynamic') : t('cloud.noStatic')}</p>
      )}
      {view === 'dynamic' && (
        <div className="mt-6">
          <Button variant="outline" size="sm" onClick={() => setShowEnded((v) => !v)}>
            {showEnded ? t('cloud.hideEnded') : t('cloud.showEnded')}
          </Button>
          {showEnded && !ended && <Skeleton className="mt-3 h-24" />}
          {showEnded && ended && (ended.length ? <InstanceTable instances={ended} showGroup /> : <p className="mt-3 text-sm text-muted-foreground">{t('cloud.noEnded')}</p>)}
        </div>
      )}
    </>
  );
}
