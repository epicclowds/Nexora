'use client';

import Link from 'next/link';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import type { ServerGroup, ServerInfo } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { HealthBadge, LifecycleBadge, SoftwareBadge, softwareName } from './cloud-badges';
import { Badge, Card, StatusDot } from './ui/primitives';

/**
 * One server group: aggregated values of its running instances (players and
 * memory summed; TPS/MSPT only as the worst instance – an average or sum of
 * tick rates would be meaningless) and the instances themselves.
 */
export function GroupCard({ group }: { group: ServerGroup }) {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const s = group.summary;
  const metrics: [string, string][] = [
    [t('cloud.running'), s.stale ? t('cloud.runningStale', { running: s.running, stale: s.stale }) : String(s.running)],
    [t('cloud.players'), s.capacity !== null ? `${s.players} / ${s.capacity}` : String(s.players)],
  ];
  if (s.memoryUsedBytes && s.memoryMaxBytes) metrics.push(['RAM', `${formatBytes(s.memoryUsedBytes, locale)} / ${formatBytes(s.memoryMaxBytes, locale)}`]);
  if (s.lowestTps !== null) metrics.push([t('cloud.lowestTps'), format.number(s.lowestTps, { maximumFractionDigits: 1 })]);
  if (s.highestMspt !== null) metrics.push([t('cloud.highestMspt'), format.number(s.highestMspt, { maximumFractionDigits: 1 })]);

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{group.name}</span>
            <HealthBadge health={s.health} />
            {!group.enabled && <Badge variant="muted">{t('cloud.disabled')}</Badge>}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {[t(`cloud.providers.${group.provider}`), group.templateName, group.serverType === 'VELOCITY' ? 'Velocity' : 'Paper', s.software.map((code) => softwareName(code)).filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="flex flex-wrap gap-1 text-xs">
          <Badge variant="outline">{t(`cloud.inventoryPolicies.${group.inventoryPolicy}`)}</Badge>
          <Badge variant="outline">{t(`cloud.statisticsScopes.${group.statisticsScope}`)}</Badge>
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
        {metrics.map(([k, v]) => (
          <div key={k} className="rounded-md bg-muted px-2 py-1.5">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        {t('cloud.last24h', { started: group.last24h.started, stopped: group.last24h.stopped, crashed: group.last24h.crashed, rejected: group.last24h.rejected })}
      </p>
      {group.instances.length > 0 ? (
        <InstanceTable instances={group.instances} />
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">{t('cloud.noInstances')}</p>
      )}
    </Card>
  );
}

export function InstanceTable({ instances, showGroup = false }: { instances: ServerInfo[]; showGroup?: boolean }) {
  const t = useTranslations();
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">{t('servers.name')}</th>
            {showGroup && <th className="py-1 pr-3 font-medium">{t('cloud.group')}</th>}
            <th className="py-1 pr-3 font-medium">{t('cloud.state')}</th>
            <th className="py-1 pr-3 font-medium">{t('cloud.players')}</th>
            <th className="py-1 pr-3 font-medium">{t('cloud.software')}</th>
            <th className="py-1 pr-3 font-medium">{t('cloud.instanceId')}</th>
            <th className="py-1 font-medium">{t('cloud.uptime')}</th>
          </tr>
        </thead>
        <tbody>
          {instances.map((i) => (
            <tr key={i.id} className="border-t">
              <td className="py-1.5 pr-3">
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot state={i.status === 'ONLINE' ? 'up' : i.status === 'PENDING' ? 'pending' : 'down'} />
                  <Link href={`/servers/${i.id}`} className="font-medium hover:underline">
                    {i.name}
                  </Link>
                </span>
              </td>
              {showGroup && <td className="py-1.5 pr-3">{i.groupName ?? '–'}</td>}
              <td className="py-1.5 pr-3">{i.dynamic ? <LifecycleBadge lifecycle={i.lifecycle} /> : <Badge variant="outline">{t('cloud.static')}</Badge>}</td>
              <td className="py-1.5 pr-3">{i.onlinePlayers ?? '–'}</td>
              <td className="py-1.5 pr-3">{i.software ? <SoftwareBadge server={i} /> : '–'}</td>
              <td className="max-w-40 truncate py-1.5 pr-3 font-mono" title={i.instanceId ?? undefined}>
                {i.instanceId ?? '–'}
              </td>
              <td className="py-1.5">
                {i.stoppedAt
                  ? t('cloud.endedAgo', { time: format.relativeTime(new Date(i.stoppedAt), now) })
                  : i.startedAt
                    ? format.relativeTime(new Date(i.startedAt), now)
                    : '–'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
