'use client';

import { useTranslations } from 'next-intl';
import type { GroupHealth, InstanceLifecycle, ServerInfo } from '@/lib/api';
import { Badge } from './ui/primitives';

const SOFTWARE_NAMES: Record<string, string> = { PAPER: 'Paper', FOLIA: 'Folia', CANVAS: 'Canvas', PURPUR: 'Purpur', VELOCITY: 'Velocity' };

/** Display name of a detected software code (PAPER, FOLIA, …); null when unknown. */
export function softwareName(code: string | null | undefined): string | null {
  if (!code || code === 'UNKNOWN') return null;
  return SOFTWARE_NAMES[code] ?? (code === 'OTHER' ? 'Other' : code);
}

/** Server software as reported by the server's own brand (Paper, Folia, Canvas, …). */
export function SoftwareBadge({ server }: { server: Pick<ServerInfo, 'software' | 'softwareVersion' | 'regionThreading' | 'type'> }) {
  const t = useTranslations('cloud');
  const name = softwareName(server.software);
  if (!name) return null;
  return (
    <Badge variant={server.regionThreading ? 'warning' : 'muted'} title={[server.softwareVersion, server.regionThreading ? t('regionThreading') : null].filter(Boolean).join(' · ')}>
      {name}
    </Badge>
  );
}

const LIFECYCLE_VARIANT: Record<InstanceLifecycle, 'default' | 'muted' | 'danger' | 'warning' | 'info'> = {
  STARTING: 'info',
  ONLINE: 'default',
  STALE: 'warning',
  STOPPING: 'info',
  STOPPED: 'muted',
  TIMED_OUT: 'danger',
  REPLACED: 'muted',
};

export function LifecycleBadge({ lifecycle }: { lifecycle: InstanceLifecycle | null | undefined }) {
  const t = useTranslations('cloud.lifecycle');
  if (!lifecycle) return null;
  return <Badge variant={LIFECYCLE_VARIANT[lifecycle]}>{t(lifecycle)}</Badge>;
}

export function HealthBadge({ health }: { health: GroupHealth }) {
  const t = useTranslations('cloud.health');
  const variant = health === 'HEALTHY' ? 'default' : health === 'DEGRADED' ? 'warning' : health === 'DOWN' ? 'danger' : 'muted';
  return <Badge variant={variant}>{t(health)}</Badge>;
}
