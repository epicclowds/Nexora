'use client';

import { Check, Copy, Download, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from './confirm-dialog';
import { HealthBadge } from './cloud-badges';
import { Toggle } from './minecraft-integration';
import { useToast } from './toaster';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Textarea } from './ui/primitives';
import {
  api,
  errorKey,
  type CloudProvider,
  type CreatedEnrollmentKey,
  type InventoryPolicy,
  type ServerGroup,
  type ServerGroupDetail,
  type ServerGroupSettings,
  type SetupStatus,
  type StatisticsScope,
} from '@/lib/api';
import { deploymentExample, environmentVariables, generateTemplateConfig, runtimeSources } from '@/lib/cloud-config';
import { configPath } from '@/lib/plugin-config';
import { createZip, downloadFile } from '@/lib/zip';

const NAME_PATTERN = /^[A-Za-z0-9_.-]{2,64}$/;
const PROVIDERS: CloudProvider[] = ['GENERIC', 'CLOUDNET', 'SIMPLECLOUD'];
const INVENTORY_POLICIES: InventoryPolicy[] = ['EDIT', 'READ_ONLY', 'EXTERNAL', 'DISABLED'];
const STATISTICS_SCOPES: StatisticsScope[] = ['INSTANCE', 'INSTANCE_NAME', 'DISABLED'];

const DEFAULTS: ServerGroupSettings = {
  name: '',
  description: null,
  serverType: 'PAPER',
  provider: 'GENERIC',
  templateName: null,
  enabled: true,
  maxInstances: 20,
  inventoryPolicy: 'EDIT',
  statisticsScope: 'INSTANCE',
  heartbeatIntervalSeconds: 15,
  offlineTimeoutSeconds: 90,
  credentialTtlMinutes: 60,
  retentionDays: 14,
  allowedNetworks: null,
  debug: false,
};

/**
 * Settings → Minecraft integration → Cloud templates: server groups for
 * dynamically started servers, their enrollment keys, and a configuration
 * generator for CloudNet, SimpleCloud and generic deployments.
 */
export function CloudTemplates() {
  const t = useTranslations();
  const toast = useToast();
  const [groups, setGroups] = useState<ServerGroup[] | null>(null);
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const [detail, setDetail] = useState<ServerGroupDetail | null>(null);

  const loadGroups = useCallback(async () => {
    try {
      const list = await api<ServerGroup[]>('/cloud/groups');
      setGroups(list);
      setSelected((current) => current ?? list[0]?.id ?? 'new');
    } catch (err) {
      toast(t(`errors.${errorKey(err)}`), 'error');
    }
  }, [t, toast]);

  const loadDetail = useCallback(async () => {
    if (!selected || selected === 'new') {
      setDetail(null);
      return;
    }
    try {
      setDetail(await api<ServerGroupDetail>(`/cloud/groups/${selected}`));
    } catch (err) {
      toast(t(`errors.${errorKey(err)}`), 'error');
    }
  }, [selected, t, toast]);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);
  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  async function refresh() {
    await Promise.all([loadGroups(), loadDetail()]);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('cloud.templatesTitle')}</CardTitle>
        <CardDescription>{t('cloud.templatesDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <div className="flex flex-wrap gap-2">
          {groups?.map((g) => (
            <Button key={g.id} variant={selected === g.id ? 'default' : 'outline'} size="sm" onClick={() => setSelected(g.id)}>
              {g.name}
              <span className="text-xs opacity-75">{g.summary.running}</span>
            </Button>
          ))}
          <Button variant={selected === 'new' ? 'default' : 'outline'} size="sm" onClick={() => setSelected('new')}>
            <Plus aria-hidden /> {t('cloud.newGroup')}
          </Button>
        </div>

        {selected === 'new' && (
          <GroupForm
            key="new"
            initial={DEFAULTS}
            onSubmit={async (values) => {
              const created = await api<{ id: string }>('/cloud/groups', { method: 'POST', body: values });
              toast(t('cloud.groupCreated', { group: values.name }));
              setSelected(created.id);
              await loadGroups();
            }}
          />
        )}

        {detail && selected === detail.id && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <HealthBadge health={detail.summary.health} />
              <span className="text-muted-foreground">{t('cloud.groupSummary', { running: detail.summary.running, players: detail.summary.players })}</span>
            </div>
            <GroupForm
              key={detail.id}
              initial={detail}
              onSubmit={async (values) => {
                await api(`/cloud/groups/${detail.id}`, { method: 'PATCH', body: values });
                toast(t('settings.saved'));
                await refresh();
              }}
              onDelete={async () => {
                await api(`/cloud/groups/${detail.id}`, { method: 'DELETE' });
                toast(t('cloud.groupDeleted', { group: detail.name }));
                setSelected(null);
                setDetail(null);
                await loadGroups();
              }}
            />
            <EnrollmentKeys group={detail} onChange={refresh} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function GroupForm({ initial, onSubmit, onDelete }: { initial: ServerGroupSettings; onSubmit: (values: ServerGroupSettings) => Promise<void>; onDelete?: () => Promise<void> }) {
  const t = useTranslations();
  const toast = useToast();
  const [values, setValues] = useState<ServerGroupSettings>(() => pick(initial));
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof ServerGroupSettings>(key: K, value: ServerGroupSettings[K]) => setValues((v) => ({ ...v, [key]: value }));
  const nameValid = NAME_PATTERN.test(values.name.trim());
  const isNew = !onDelete;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSubmit({ ...values, name: values.name.trim() });
    } catch (err) {
      toast(t(`errors.${errorKey(err)}`), 'error');
    } finally {
      setBusy(false);
    }
  }

  const number = (key: 'maxInstances' | 'heartbeatIntervalSeconds' | 'offlineTimeoutSeconds' | 'credentialTtlMinutes' | 'retentionDays', min: number, max: number, hint?: string) => (
    <Field label={t(`cloud.fields.${key}`)} hint={hint ?? t('integration.range', { min, max })} htmlFor={`grp-${key}`}>
      <Input id={`grp-${key}`} type="number" min={min} max={max} value={Number.isFinite(values[key]) ? values[key] : ''} onChange={(e) => set(key, e.target.valueAsNumber)} required />
    </Field>
  );

  return (
    <form onSubmit={submit} className="grid gap-4 rounded-lg border p-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('cloud.fields.name')} hint={t('cloud.fields.nameHint')} htmlFor="grp-name">
          <Input id="grp-name" value={values.name} onChange={(e) => set('name', e.target.value)} placeholder="Lobby" maxLength={64} required />
        </Field>
        <Field label={t('settings.serverType')} htmlFor="grp-type">
          <Select id="grp-type" value={values.serverType} disabled={!isNew} onChange={(e) => set('serverType', e.target.value as ServerGroupSettings['serverType'])}>
            <option value="PAPER">{t('integration.paper')}</option>
            <option value="VELOCITY">{t('integration.velocity')}</option>
          </Select>
        </Field>
        <Field label={t('cloud.provider')} htmlFor="grp-provider">
          <Select id="grp-provider" value={values.provider} onChange={(e) => set('provider', e.target.value as CloudProvider)}>
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {t(`cloud.providers.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('cloud.template')} hint={t('cloud.fields.templateHint')} htmlFor="grp-template">
          <Input id="grp-template" value={values.templateName ?? ''} onChange={(e) => set('templateName', e.target.value || null)} placeholder="Lobby/default" maxLength={128} />
        </Field>
        <Field label={t('cloud.inventoryPolicy')} hint={t(`cloud.inventoryPolicyHints.${values.inventoryPolicy}`)} htmlFor="grp-inv">
          <Select id="grp-inv" value={values.inventoryPolicy} onChange={(e) => set('inventoryPolicy', e.target.value as InventoryPolicy)}>
            {INVENTORY_POLICIES.map((p) => (
              <option key={p} value={p}>
                {t(`cloud.inventoryPolicies.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('cloud.statisticsScope')} hint={t(`cloud.statisticsScopeHints.${values.statisticsScope}`)} htmlFor="grp-stats">
          <Select id="grp-stats" value={values.statisticsScope} onChange={(e) => set('statisticsScope', e.target.value as StatisticsScope)}>
            {STATISTICS_SCOPES.map((p) => (
              <option key={p} value={p}>
                {t(`cloud.statisticsScopes.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
        {number('maxInstances', 1, 1000)}
        {number('heartbeatIntervalSeconds', 5, 300)}
        {number('offlineTimeoutSeconds', 30, 3600, t('cloud.fields.offlineTimeoutHint'))}
        {number('credentialTtlMinutes', 10, 1440, t('cloud.fields.credentialTtlHint'))}
        {number('retentionDays', 1, 365, t('cloud.fields.retentionHint'))}
        <Field label={t('cloud.fields.allowedNetworks')} hint={t('cloud.fields.allowedNetworksHint')} htmlFor="grp-net">
          <Input id="grp-net" value={values.allowedNetworks ?? ''} onChange={(e) => set('allowedNetworks', e.target.value || null)} placeholder="10.0.0.0/8, 172.16.0.0/12" maxLength={512} />
        </Field>
      </div>
      <Field label={t('cloud.fields.description')} htmlFor="grp-desc">
        <Textarea id="grp-desc" rows={2} value={values.description ?? ''} onChange={(e) => set('description', e.target.value || null)} maxLength={255} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Toggle label={t('cloud.fields.enabled')} hint={t('cloud.fields.enabledHint')} checked={values.enabled} onChange={(v) => set('enabled', v)} />
        <Toggle label={t('cloud.fields.debug')} hint={t('cloud.fields.debugHint')} checked={values.debug} onChange={(v) => set('debug', v)} />
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="submit" disabled={busy || !nameValid}>
          {isNew ? t('cloud.createGroup') : t('common.save')}
        </Button>
        {onDelete && (
          <ConfirmDialog
            trigger={
              <Button type="button" variant="outline">
                <Trash2 aria-hidden /> {t('cloud.deleteGroup')}
              </Button>
            }
            title={t('cloud.deleteGroup')}
            description={t('cloud.deleteGroupConfirm', { group: initial.name })}
            confirmLabel={t('cloud.deleteGroup')}
            destructive
            onConfirm={async () => {
              try {
                await onDelete();
              } catch (err) {
                toast(t(`errors.${errorKey(err)}`), 'error');
              }
            }}
          />
        )}
      </div>
    </form>
  );
}

function pick(g: ServerGroupSettings): ServerGroupSettings {
  const out = {} as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS)) out[key] = (g as unknown as Record<string, unknown>)[key];
  return out as unknown as ServerGroupSettings;
}

function EnrollmentKeys({ group, onChange }: { group: ServerGroupDetail; onChange: () => Promise<void> }) {
  const t = useTranslations();
  const format = useFormatter();
  const toast = useToast();
  const [label, setLabel] = useState('');
  const [expiresInDays, setExpiresInDays] = useState<number | ''>('');
  const [created, setCreated] = useState<CreatedEnrollmentKey | null>(null);
  const [busy, setBusy] = useState(false);
  const date = (v: string | null) => (v ? format.dateTime(new Date(v), { dateStyle: 'medium', timeStyle: 'short' }) : '–');

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      setCreated(await api<CreatedEnrollmentKey>(`/cloud/groups/${group.id}/keys`, { method: 'POST', body: { label: label.trim() || null, expiresInDays: expiresInDays || null } }));
      setLabel('');
      setExpiresInDays('');
      await onChange();
    } catch (err) {
      toast(t(`errors.${errorKey(err)}`), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(keyId: string, stopInstances: boolean) {
    try {
      const result = await api<{ stoppedInstances: number }>(`/cloud/groups/${group.id}/keys/${keyId}/revoke`, { method: 'POST', body: { stopInstances } });
      toast(t('cloud.keyRevoked', { count: result.stoppedInstances }));
      await onChange();
    } catch (err) {
      toast(t(`errors.${errorKey(err)}`), 'error');
    }
  }

  return (
    <div className="grid gap-4">
      <div>
        <h3 className="text-sm font-semibold">{t('cloud.keysTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('cloud.keysDescription')}</p>
      </div>
      <form onSubmit={create} className="flex flex-wrap items-end gap-3">
        <Field label={t('cloud.keyLabel')} htmlFor="key-label">
          <Input id="key-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="CloudNet node 1" maxLength={64} />
        </Field>
        <Field label={t('cloud.keyExpiresInDays')} hint={t('cloud.keyExpiresHint')} htmlFor="key-exp">
          <Input id="key-exp" type="number" min={1} max={3650} value={expiresInDays} onChange={(e) => setExpiresInDays(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : '')} />
        </Field>
        <Button type="submit" disabled={busy}>
          <KeyRound aria-hidden /> {t('cloud.createKey')}
        </Button>
      </form>
      {group.keys.length > 0 && (
        <ul className="grid gap-2 text-sm">
          {group.keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
              <span className="grid gap-0.5">
                <span className="font-mono text-xs">{k.keyId}</span>
                <span className="text-xs text-muted-foreground">
                  {[k.label, t('cloud.keyStats', { registrations: k.registrations, lastUsed: date(k.lastUsedAt) }), k.expiresAt ? t('cloud.keyExpiresAt', { date: date(k.expiresAt) }) : null].filter(Boolean).join(' · ')}
                </span>
              </span>
              {k.revokedAt ? (
                <Badge variant="muted">{t('servers.revoked')}</Badge>
              ) : (
                <span className="flex gap-2">
                  <ConfirmDialog
                    trigger={
                      <Button variant="outline" size="sm">
                        {t('cloud.revokeKey')}
                      </Button>
                    }
                    title={t('cloud.revokeKey')}
                    description={t('cloud.revokeKeyConfirm')}
                    confirmLabel={t('cloud.revokeKey')}
                    onConfirm={() => revoke(k.id, false)}
                  />
                  <ConfirmDialog
                    trigger={
                      <Button variant="outline" size="sm">
                        {t('cloud.revokeKeyAndStop')}
                      </Button>
                    }
                    title={t('cloud.revokeKeyAndStop')}
                    description={t('cloud.revokeKeyAndStopConfirm')}
                    confirmLabel={t('cloud.revokeKeyAndStop')}
                    destructive
                    onConfirm={() => revoke(k.id, true)}
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {created && <Alert variant="success">{t('cloud.keyCreated')}</Alert>}
      <Generator group={group} enrollmentKey={created?.enrollmentKey ?? ''} />
    </div>
  );
}

/** Template configuration and deployment examples (values identical for all instances). */
function Generator({ group, enrollmentKey }: { group: ServerGroupDetail; enrollmentKey: string }) {
  const t = useTranslations();
  const [provider, setProvider] = useState<CloudProvider>(group.provider);
  const [keyInConfig, setKeyInConfig] = useState(false);
  const [backendUrl, setBackendUrl] = useState('');
  const [version, setVersion] = useState('x.y.z');

  useEffect(() => {
    api<{ dashboardUrl: string }>('/settings/network')
      .then((n) => setBackendUrl((v) => v || n.dashboardUrl || window.location.origin))
      .catch(() => setBackendUrl((v) => v || window.location.origin));
    api<SetupStatus>('/setup/status')
      .then((s) => setVersion(s.version))
      .catch(() => undefined);
  }, []);
  useEffect(() => setProvider(group.provider), [group.provider]);

  const options = useMemo(
    () => ({ kind: group.serverType, backendUrl, provider, group: group.name, enrollmentKey, keyInConfig, language: 'en-US' }),
    [group.serverType, backendUrl, provider, group.name, enrollmentKey, keyInConfig],
  );
  const config = useMemo(() => generateTemplateConfig(options), [options]);
  const env = environmentVariables(options);
  const example = deploymentExample(options, version);
  const sources = runtimeSources(provider);

  function download() {
    const folder = configPath(options.kind).replace(/\/config\.properties$/, '');
    const zip = createZip([
      { name: `${folder}/config.properties`, content: config },
      { name: 'CLOUD-SETUP.md', content: example },
      { name: 'nexora.env', content: env.map(([k, v]) => `${k}=${v}`).join('\n') + '\n' },
    ]);
    downloadFile(`nexora-${group.name.replace(/[^A-Za-z0-9_.-]/g, '_')}-template.zip`, zip, 'application/zip');
  }

  return (
    <div className="grid gap-4 rounded-lg border p-4">
      <div>
        <h3 className="text-sm font-semibold">{t('cloud.generatorTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('cloud.generatorDescription')}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('cloud.provider')} htmlFor="gen-provider">
          <Select id="gen-provider" value={provider} onChange={(e) => setProvider(e.target.value as CloudProvider)}>
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {t(`cloud.providers.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('integration.backendUrl')} htmlFor="gen-url">
          <Input id="gen-url" value={backendUrl} onChange={(e) => setBackendUrl(e.target.value)} />
        </Field>
      </div>
      <Toggle label={t('cloud.keyInConfig')} hint={t('cloud.keyInConfigHint')} checked={keyInConfig} onChange={setKeyInConfig} />
      {!enrollmentKey && <p className="text-xs text-muted-foreground">{t('cloud.keyPlaceholderHint')}</p>}
      <dl className="grid gap-2 text-xs sm:grid-cols-2">
        <div>
          <dt className="font-medium">{t('cloud.staticValues')}</dt>
          <dd className="text-muted-foreground">{t('cloud.staticValuesList')}</dd>
        </div>
        <div>
          <dt className="font-medium">{t('cloud.runtimeValues')}</dt>
          <dd className="text-muted-foreground">
            {t('cloud.runtimeName')}: {sources.name} · {t('cloud.instanceId')}: {sources.instanceId} · {t('cloud.group')}: {sources.group} · {t('cloud.template')}: {sources.template}
          </dd>
        </div>
      </dl>
      <Preview title={configPath(options.kind)} text={config} />
      <Preview title={t('cloud.environment')} text={env.map(([k, v]) => `${k}=${v}`).join('\n')} />
      <Preview title={t('cloud.deploymentExample')} text={example} />
      <div>
        <Button variant="outline" onClick={download}>
          <Download aria-hidden /> {t('cloud.downloadTemplate')}
        </Button>
      </div>
    </div>
  );
}

function Preview({ title, text }: { title: string; text: string }) {
  const t = useTranslations();
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted-foreground">{title}</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? t('common.copied') : t('common.copy')}
        </Button>
      </div>
      <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 text-xs">{text}</pre>
    </div>
  );
}
