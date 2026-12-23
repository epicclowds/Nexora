'use client';

import { MAX_CHAT_LENGTH, MAX_LOG_RETENTION_DAYS, MIN_CHAT_LENGTH, PERMISSIONS, UNGROUPED } from '@mnm/shared-types';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { api, errorKey, type LogCollector, type LogFilterOptions, type LoggingSettings as Settings } from '@/lib/api';
import { loggingWarnings, parseCommandList } from '@/lib/logs';
import { useAuth } from './auth-provider';
import { ConfirmDialog } from './confirm-dialog';
import { useToast } from './toaster';
import { Dialog, DialogContent } from './ui/dialog';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Skeleton, Textarea } from './ui/primitives';
import { Switch } from './ui/switch';
import { TBody, TD, TH, THead, TR, Table } from './ui/table';

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4 rounded-lg border p-3 text-sm">
      <span>
        <span className="font-medium">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  );
}

function GroupPicker({ value, groups, disabled, onChange }: { value: string[] | null; groups: LogFilterOptions['groups']; disabled: boolean; onChange: (value: string[] | null) => void }) {
  const t = useTranslations('logging');
  const tl = useTranslations('logs');
  const options = [...groups, { id: UNGROUPED, name: tl('ungrouped') }];
  return (
    <fieldset className="grid gap-2" disabled={disabled}>
      <legend className="mb-1.5 text-sm font-medium leading-none">{t('groups')}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="accent-primary" checked={value === null} onChange={(e) => onChange(e.target.checked ? null : options.map((g) => g.id))} />
        {t('allGroups')}
      </label>
      {value !== null && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 pl-5">
          {options.map((g) => (
            <label key={g.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-primary" checked={value.includes(g.id)} onChange={(e) => onChange(e.target.checked ? [...value, g.id] : value.filter((id) => id !== g.id))} />
              {g.name}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** Text is parsed on blur, so typing commas and spaces works normally. */
function CommandList({ id, label, hint, value, disabled, onChange }: { id: string; label: string; hint: string; value: string[]; disabled: boolean; onChange: (value: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  useEffect(() => setText(value.join(', ')), [value]);
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      <Textarea id={id} className="font-mono text-xs" value={text} disabled={disabled} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={() => onChange(parseCommandList(text))} />
    </Field>
  );
}

const RETENTION = [7, 14, 30, 60, 90, 180, 365].filter((d) => d <= MAX_LOG_RETENTION_DAYS);

/** Settings → Monitoring: what is logged, for how long, and deletion of existing logs. */
export function LoggingSettings() {
  const t = useTranslations('logging');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const toast = useToast();
  const { can } = useAuth();
  const canSettings = can(PERMISSIONS.MONITORING_LOGGING_SETTINGS);
  const canRetention = can(PERMISSIONS.MONITORING_LOGGING_RETENTION);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [groups, setGroups] = useState<LogFilterOptions['groups']>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    api<Settings>('/monitoring/settings')
      .then((s) => {
        setSaved(s);
        setDraft(s);
      })
      .catch((err: unknown) => setError(te(errorKey(err))));
    if (canSettings) api<LogFilterOptions>('/monitoring/filters').then((o) => setGroups(o.groups)).catch(() => undefined);
  }, [te, canSettings]);

  if (!saved || !draft) return error ? <Alert variant="destructive">{error}</Alert> : <Skeleton className="h-64" />;

  const chat = (patch: Partial<Settings['chat']>) => setDraft((d) => d && { ...d, chat: { ...d.chat, ...patch } });
  const commands = (patch: Partial<Settings['commands']>) => setDraft((d) => d && { ...d, commands: { ...d.commands, ...patch } });
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const warnings = loggingWarnings(saved, draft);

  async function save() {
    setBusy(true);
    try {
      const next = await api<Settings>('/monitoring/settings', { method: 'PUT', body: draft });
      setSaved(next);
      setDraft(next);
      setConfirming(false);
      toast(t('saved'));
    } catch (err) {
      setConfirming(false);
      toast(te(errorKey(err)), 'error');
    } finally {
      setBusy(false);
    }
  }

  const retention = (id: string, value: number, onChange: (days: number) => void): ReactNode => (
    <Field label={t('retention')} hint={t('retentionHint')} htmlFor={id}>
      <Select id={id} value={value} disabled={!canRetention} onChange={(e) => onChange(Number(e.target.value))}>
        {[...new Set([...RETENTION, value])].sort((a, b) => a - b).map((d) => (
          <option key={d} value={d}>
            {t('days', { count: d })}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <>
      <Alert>
        <p className="font-medium">{t('privacyTitle')}</p>
        <p className="mt-1 text-muted-foreground">{t('privacyNotice')}</p>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>{t('chatTitle')}</CardTitle>
          <CardDescription>{t('chatDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Toggle label={t('chatEnabled')} checked={draft.chat.enabled} disabled={!canSettings} onChange={(enabled) => chat({ enabled })} />
          <div className="grid gap-4 md:grid-cols-2">
            <Toggle label={t('recordCancelled')} hint={t('recordCancelledHint')} checked={draft.chat.recordCancelled} disabled={!canSettings || !draft.chat.enabled} onChange={(recordCancelled) => chat({ recordCancelled })} />
            <Toggle label={t('liveEnabled')} hint={t('liveEnabledHint')} checked={draft.chat.liveEnabled} disabled={!canSettings || !draft.chat.enabled} onChange={(liveEnabled) => chat({ liveEnabled })} />
          </div>
          <GroupPicker value={draft.chat.groupIds} groups={groups} disabled={!canSettings} onChange={(groupIds) => chat({ groupIds })} />
          <div className="grid gap-4 md:grid-cols-2">
            {retention('chat-retention', draft.chat.retentionDays, (retentionDays) => chat({ retentionDays }))}
            <Field label={t('maxLength')} hint={t('maxLengthHint', { min: MIN_CHAT_LENGTH, max: MAX_CHAT_LENGTH })} htmlFor="chat-length">
              <Input id="chat-length" type="number" min={MIN_CHAT_LENGTH} max={MAX_CHAT_LENGTH} disabled={!canSettings} value={draft.chat.maxMessageLength} onChange={(e) => chat({ maxMessageLength: Number(e.target.value) })} />
            </Field>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('commandsTitle')}</CardTitle>
          <CardDescription>{t('commandsDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Toggle label={t('commandsEnabled')} checked={draft.commands.enabled} disabled={!canSettings} onChange={(enabled) => commands({ enabled })} />
          <div className="grid gap-4 md:grid-cols-2">
            <Toggle label={t('recordAllowed')} hint={t('recordAllowedHint')} checked={draft.commands.recordAllowed} disabled={!canSettings || !draft.commands.enabled} onChange={(recordAllowed) => commands({ recordAllowed })} />
            <Toggle label={t('recordDenied')} hint={t('recordDeniedHint')} checked={draft.commands.recordDenied} disabled={!canSettings || !draft.commands.enabled} onChange={(recordDenied) => commands({ recordDenied })} />
          </div>
          <GroupPicker value={draft.commands.groupIds} groups={groups} disabled={!canSettings} onChange={(groupIds) => commands({ groupIds })} />
          <Field label={t('argumentPolicy')} hint={t('argumentPolicyHint')} htmlFor="argument-policy">
            <Select id="argument-policy" value={draft.commands.argumentPolicy} disabled={!canSettings} onChange={(e) => commands({ argumentPolicy: e.target.value as Settings['commands']['argumentPolicy'] })}>
              <option value="APPROVED_ONLY">{t('policies.APPROVED_ONLY')}</option>
              <option value="NAME_ONLY">{t('policies.NAME_ONLY')}</option>
            </Select>
          </Field>
          {draft.commands.argumentPolicy === 'APPROVED_ONLY' && <CommandList id="full" label={t('fullCommands')} hint={t('fullCommandsHint')} value={draft.commands.fullArgumentCommands} disabled={!canSettings} onChange={(fullArgumentCommands) => commands({ fullArgumentCommands })} />}
          <CommandList id="sensitive" label={t('sensitiveCommands')} hint={t('sensitiveCommandsHint')} value={draft.commands.sensitiveCommands} disabled={!canSettings} onChange={(sensitiveCommands) => commands({ sensitiveCommands })} />
          <CommandList id="excluded" label={t('excludedCommands')} hint={t('excludedCommandsHint')} value={draft.commands.excludedCommands} disabled={!canSettings} onChange={(excludedCommands) => commands({ excludedCommands })} />
          <div className="grid gap-4 md:grid-cols-2">{retention('command-retention', draft.commands.retentionDays, (retentionDays) => commands({ retentionDays }))}</div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">{t('syncHint')}</span>
        <Button variant="outline" disabled={!dirty || busy} onClick={() => setDraft(saved)}>
          {tc('cancel')}
        </Button>
        <Button disabled={!dirty || busy} onClick={() => (warnings.length ? setConfirming(true) : void save())}>
          {busy ? tc('saving') : tc('save')}
        </Button>
      </div>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent title={t('confirmTitle')} description={t('confirmDescription')} closeLabel={tc('close')}>
          <ul className="grid list-disc gap-2 pl-5 text-sm">
            {warnings.map((w) => (
              <li key={w}>{t(`warnings.${w}`)}</li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
              {tc('cancel')}
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              {t('confirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {canSettings && <Collectors />}
      {canRetention && <EraseLogs />}
    </>
  );
}

function Collectors() {
  const t = useTranslations('logging');
  const format = useFormatter();
  const [items, setItems] = useState<LogCollector[] | null>(null);
  const load = useCallback(() => void api<LogCollector[]>('/monitoring/status').then(setItems).catch(() => undefined), []);
  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);
  if (!items) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('statusTitle')}</CardTitle>
        <CardDescription>{t('statusDescription')}</CardDescription>
      </CardHeader>
      {items.length === 0 ? (
        <CardContent className="text-sm text-muted-foreground">{t('statusEmpty')}</CardContent>
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>{t('statusServer')}</TH>
              <TH>{t('chatTitle')}</TH>
              <TH>{t('commandsTitle')}</TH>
              <TH>{t('statusQueue')}</TH>
              <TH>{t('statusDropped')}</TH>
            </TR>
          </THead>
          <TBody>
            {items.map((s) => (
              <TR key={s.id}>
                <TD>
                  {s.name}
                  {s.group && <span className="block text-xs text-muted-foreground">{s.group}</span>}
                </TD>
                <TD>{s.type === 'VELOCITY' ? '–' : <Badge variant={s.chat ? 'default' : 'muted'}>{s.chat ? t('on') : t('off')}</Badge>}</TD>
                <TD>
                  <Badge variant={s.commands ? 'default' : 'muted'}>{s.commands ? t('on') : t('off')}</Badge>
                </TD>
                {s.queue ? (
                  <>
                    <TD className="tabular-nums">{`${format.number(s.queue.pending)} / ${format.number(s.queue.capacity)}`}</TD>
                    <TD className="tabular-nums">{s.queue.dropped > 0 ? <Badge variant="warning">{format.number(s.queue.dropped)}</Badge> : 0}</TD>
                  </>
                ) : (
                  <TD colSpan={2} className="text-muted-foreground">
                    {t('statusUnsupported')}
                  </TD>
                )}
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}

const UUID = /^[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;

function EraseLogs() {
  const t = useTranslations('logging');
  const te = useTranslations('errors');
  const toast = useToast();
  const [kind, setKind] = useState<'both' | 'chat' | 'commands'>('both');
  const [player, setPlayer] = useState('');
  const [before, setBefore] = useState('');
  const uuid = player.trim();
  const invalid = uuid !== '' && !UUID.test(uuid);
  const all = !uuid && !before;

  async function erase(mode: 'DELETE' | 'ANONYMIZE') {
    try {
      const body = { kinds: kind === 'both' ? ['chat', 'commands'] : [kind], mode, ...(uuid ? { playerUuid: uuid } : {}), ...(before ? { before: new Date(before).toISOString() } : {}) };
      const result = await api<{ chat: number; commands: number }>('/monitoring/erase', { method: 'POST', body });
      toast(t('erased', { chat: result.chat, commands: result.commands }));
    } catch (err) {
      toast(te(errorKey(err)), 'error');
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('eraseTitle')}</CardTitle>
        <CardDescription>{t('eraseDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label={t('eraseKind')} htmlFor="erase-kind">
            <Select id="erase-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="both">{t('eraseBoth')}</option>
              <option value="chat">{t('chatTitle')}</option>
              <option value="commands">{t('commandsTitle')}</option>
            </Select>
          </Field>
          <Field label={t('erasePlayer')} hint={t('erasePlayerHint')} error={invalid ? t('invalidUuid') : null} htmlFor="erase-player">
            <Input id="erase-player" className="font-mono text-xs" value={player} aria-invalid={invalid} onChange={(e) => setPlayer(e.target.value)} />
          </Field>
          <Field label={t('eraseBefore')} hint={t('eraseBeforeHint')} htmlFor="erase-before">
            <Input id="erase-before" type="date" value={before} onChange={(e) => setBefore(e.target.value)} />
          </Field>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {(['ANONYMIZE', 'DELETE'] as const).map((mode) => (
            <ConfirmDialog
              key={mode}
              destructive
              trigger={
                <Button variant={mode === 'DELETE' ? 'destructive' : 'outline'} disabled={invalid}>
                  {t(`eraseModes.${mode}`)}
                </Button>
              }
              title={t(`eraseConfirm.${mode}`)}
              description={all ? t('eraseAllWarning') : t('eraseWarning')}
              confirmLabel={t(`eraseModes.${mode}`)}
              onConfirm={() => erase(mode)}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
