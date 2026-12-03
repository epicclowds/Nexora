'use client';

import { PERMISSIONS } from '@mnm/shared-types';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useAuth } from './auth-provider';
import { LifecycleBadge } from './cloud-badges';
import { ConfirmDialog } from './confirm-dialog';
import { useToast } from './toaster';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Select } from './ui/primitives';
import { api, errorKey, type InstanceEvent, type ServerDetail, type ServerGroup } from '@/lib/api';

/** Server detail: cloud instance identity and lifecycle, or the group of a static server. */
export function InstanceDetails({ server, onChange }: { server: ServerDetail; onChange: () => Promise<void> }) {
  const t = useTranslations();
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const toast = useToast();
  const { can } = useAuth();
  const canManage = can(PERMISSIONS.SERVERS_MANAGE);
  const [events, setEvents] = useState<InstanceEvent[] | null>(null);
  const [groups, setGroups] = useState<ServerGroup[] | null>(null);

  useEffect(() => {
    if (server.dynamic) {
      api<InstanceEvent[]>(`/cloud/instances/${server.id}/events`).then(setEvents).catch(() => setEvents([]));
    } else if (canManage) {
      api<ServerGroup[]>('/cloud/groups').then(setGroups).catch(() => setGroups([]));
    }
  }, [server.id, server.dynamic, server.lifecycle, canManage]);

  async function run(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      toast(success);
      await onChange();
    } catch (err) {
      toast(t(`errors.${errorKey(err)}`), 'error');
    }
  }

  const date = (value: string | null | undefined) => (value ? format.dateTime(new Date(value), { dateStyle: 'medium', timeStyle: 'medium' }) : '–');

  if (!server.dynamic) {
    if (!canManage && !server.groupName) return null;
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t('cloud.group')}</CardTitle>
          <CardDescription>{t('cloud.staticGroupHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          {canManage && groups ? (
            <Field label={t('cloud.group')} htmlFor="srv-group">
              <Select
                id="srv-group"
                className="max-w-xs"
                value={server.groupId ?? ''}
                onChange={(e) => void run(() => api(`/cloud/servers/${server.id}/group`, { method: 'PATCH', body: { groupId: e.target.value || null } }), t('settings.saved'))}
              >
                <option value="">{t('cloud.noGroup')}</option>
                {groups
                  .filter((g) => g.serverType === server.type)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
              </Select>
            </Field>
          ) : (
            <p className="text-sm">{server.groupName ?? t('cloud.noGroup')}</p>
          )}
        </CardContent>
      </Card>
    );
  }

  const ended = server.lifecycle === 'STOPPED' || server.lifecycle === 'TIMED_OUT' || server.lifecycle === 'REPLACED';
  const facts: [string, React.ReactNode][] = [
    [t('cloud.group'), server.groupName ?? '–'],
    [t('cloud.state'), <LifecycleBadge key="l" lifecycle={server.lifecycle} />],
    [t('cloud.instanceId'), <span key="i" className="break-all font-mono text-xs">{server.instanceId ?? '–'}</span>],
    [t('cloud.provider'), server.cloudProvider ? t(`cloud.providers.${server.cloudProvider}`) : '–'],
    [t('cloud.template'), server.templateName ?? '–'],
    [t('cloud.started'), date(server.startedAt)],
    [t('cloud.ended'), date(server.stoppedAt)],
    [t('cloud.inventoryPolicy'), server.inventoryPolicy ? t(`cloud.inventoryPolicies.${server.inventoryPolicy}`) : '–'],
  ];
  const activeCredential = server.credentials.find((c) => !c.revokedAt);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('cloud.instance')}</CardTitle>
        <CardDescription>{t('cloud.instanceHint')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {facts.map(([label, value]) => (
            <div key={label} className="rounded-lg border px-4 py-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        {activeCredential?.expiresAt && (
          <p className="text-xs text-muted-foreground">{t('cloud.credentialExpires', { time: format.relativeTime(new Date(activeCredential.expiresAt), now) })}</p>
        )}
        {canManage && !ended && (
          <div>
            <ConfirmDialog
              trigger={<Button variant="outline">{t('cloud.revokeInstance')}</Button>}
              title={t('cloud.revokeInstance')}
              description={t('cloud.revokeInstanceConfirm', { server: server.name })}
              confirmLabel={t('cloud.revokeInstance')}
              destructive
              onConfirm={() => run(() => api(`/cloud/instances/${server.id}/revoke`, { method: 'POST' }), t('cloud.instanceRevoked'))}
            />
          </div>
        )}
        <div>
          <h3 className="mb-2 text-sm font-medium">{t('cloud.history')}</h3>
          {events && events.length === 0 && <p className="text-sm text-muted-foreground">{t('cloud.noEvents')}</p>}
          {events && events.length > 0 && (
            <ul className="grid gap-1 text-xs">
              {events.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{date(e.at)}</span>
                  <Badge variant={e.type === 'CRASHED' || e.type === 'TIMED_OUT' || e.type === 'REJECTED' ? 'danger' : 'muted'}>{t(`cloud.events.${e.type}`)}</Badge>
                  {e.message && <span>{e.message}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
