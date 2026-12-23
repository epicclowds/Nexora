'use client';

import { CHAT_LOG_STATUSES, COMMAND_LOG_STATUSES, COMMAND_SOURCES, EXECUTOR_TYPES, PERMISSIONS, UNGROUPED } from '@mnm/shared-types';
import { Bot, Download, Pause, Play, Terminal } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type ChatLogEntry, type CommandLogDetail, type CommandLogEntry, errorKey, type LogFilterOptions, type LogPage } from '@/lib/api';
import { LIVE_BUFFER, logQuery, mergeLive, newestId, type Period, PERIODS } from '@/lib/logs';
import { useAuth } from './auth-provider';
import { PlayerHead } from './player-skin';
import { useLiveRefresh } from './realtime-provider';
import { Dialog, DialogContent } from './ui/dialog';
import { Alert, Badge, Button, Card, Input, Select, Skeleton, StatusDot } from './ui/primitives';
import { TBody, TD, TH, THead, TR, Table } from './ui/table';

const STATUS_VARIANT = { PROCESSED: 'default', CANCELLED: 'danger', UNKNOWN: 'muted', HANDLED: 'default', FAILED: 'warning', DENIED: 'danger' } as const;

export function useLogOptions(): LogFilterOptions | null {
  const [options, setOptions] = useState<LogFilterOptions | null>(null);
  useEffect(() => {
    api<LogFilterOptions>('/monitoring/filters').then(setOptions).catch(() => undefined);
  }, []);
  return options;
}

/** Shown instead of guessing why a list is empty. */
export function LoggingDisabledNotice({ kind }: { kind: 'chat' | 'commands' }) {
  const t = useTranslations('logs');
  const { can } = useAuth();
  return (
    <Alert className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <span>{t(kind === 'chat' ? 'chatDisabled' : 'commandsDisabled')}</span>
      {can(PERMISSIONS.MONITORING_LOGGING_SETTINGS) && (
        <Link href="/settings?section=monitoring" className="font-medium text-link hover:underline">
          {t('openSettings')}
        </Link>
      )}
    </Alert>
  );
}

/** Player identity; anonymised entries have neither name nor UUID. */
function Who({ uuid, name, type, plain }: { uuid: string | null; name: string | null; type?: CommandLogEntry['executorType']; plain?: boolean }) {
  const t = useTranslations('logs');
  if (!uuid) {
    const Icon = type === 'PLUGIN' ? Bot : Terminal;
    return (
      <span className="flex items-center gap-3 text-muted-foreground">
        {type && type !== 'PLAYER' && <Icon className="size-4" aria-hidden />}
        {name ?? (type && type !== 'PLAYER' ? t(`executors.${type}`) : t('anonymised'))}
      </span>
    );
  }
  const content = (
    <>
      <PlayerHead uuid={uuid} username={name ?? '?'} size={24} />
      <span className="font-medium">{name ?? uuid}</span>
    </>
  );
  return plain ? <span className="flex items-center gap-3">{content}</span> : (
    <Link href={`/players/${uuid}`} className="flex w-fit items-center gap-3 hover:underline" onClick={(e) => e.stopPropagation()}>
      {content}
    </Link>
  );
}

function Server({ name, group }: { name: string; group: string | null }) {
  return (
    <span className="whitespace-nowrap">
      {name}
      {group && <span className="block text-xs text-muted-foreground">{group}</span>}
    </span>
  );
}

/** Player text is always rendered as text; long words wrap. */
function Message({ entry }: { entry: ChatLogEntry }) {
  const t = useTranslations('logs');
  return (
    <span className="block min-w-48 max-w-prose whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
      {entry.message}
      {entry.originalMessage !== null && (
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {t('original')}: {entry.originalMessage}
        </span>
      )}
    </span>
  );
}

function ChatStatus({ entry }: { entry: ChatLogEntry }) {
  const t = useTranslations('logs');
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant={STATUS_VARIANT[entry.status]} title={t(`chatStatusHint.${entry.status}`)}>
        {t(`chatStatus.${entry.status}`)}
      </Badge>
      {entry.originalMessage !== null && <Badge variant="info">{t('modified')}</Badge>}
      {entry.channel && <Badge variant="outline">{entry.channel}</Badge>}
      {entry.scope && <Badge variant="muted">{t(`scope.${entry.scope}`)}</Badge>}
    </span>
  );
}

function FilterSelect({ label, value, onChange, all, children }: { label: string; value: string; onChange: (value: string) => void; all: string; children: ReactNode }) {
  return (
    <Select aria-label={label} title={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-36">
      <option value="">{all}</option>
      {children}
    </Select>
  );
}

/** Debounced filters, period, cursor pagination and export – shared by both log lists. */
function useLogList<T>(path: string, fixed: Record<string, string>) {
  const t = useTranslations();
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [period, setPeriod] = useState<Period>('d7');
  const [range, setRange] = useState({ from: '', to: '' });
  const [query, setQuery] = useState<string | null>(null);
  // Cursors of the pages before the current one.
  const [cursors, setCursors] = useState<string[]>([]);
  const [data, setData] = useState<LogPage<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fixedKey = JSON.stringify(fixed);

  useEffect(() => {
    const id = setTimeout(() => {
      setCursors([]);
      setQuery(logQuery({ ...filters, ...(JSON.parse(fixedKey) as Record<string, string>) }, period, range.from, range.to).toString());
    }, 300);
    return () => clearTimeout(id);
  }, [filters, period, range, fixedKey]);

  const cursor = cursors[cursors.length - 1];
  useEffect(() => {
    if (query === null) return;
    let active = true;
    const params = new URLSearchParams(query);
    if (cursor) params.set('cursor', cursor);
    api<LogPage<T>>(`${path}?${params}`)
      .then((page) => {
        if (!active) return;
        setData(page);
        setError(null);
      })
      .catch((err: unknown) => active && setError(t(`errors.${errorKey(err)}`)));
    return () => {
      active = false;
    };
  }, [path, query, cursor, t]);

  const download = async (format: 'csv' | 'json') => {
    try {
      // Refreshes an expired session first: the download itself is a plain navigation.
      await api('/auth/me');
      const params = new URLSearchParams(query ?? '');
      params.set('format', format);
      window.location.assign(`/api${path}/export?${params}`);
    } catch (err) {
      setError(t(`errors.${errorKey(err)}`));
    }
  };

  return {
    filters,
    set: (key: string, value: string) => setFilters((f) => ({ ...f, [key]: value })),
    period,
    setPeriod,
    range,
    setRange,
    data,
    error,
    page: cursors.length + 1,
    next: () => data?.nextCursor && setCursors((c) => [...c, data.nextCursor!]),
    previous: () => setCursors((c) => c.slice(0, -1)),
    download,
  };
}
type LogList<T> = ReturnType<typeof useLogList<T>>;

function LogFrame<T>({ list, filters, canExport, empty, children }: { list: LogList<T>; filters: ReactNode; canExport: boolean; empty: string; children: ReactNode }) {
  const t = useTranslations('logs');
  const tc = useTranslations('common');
  const { data, period, range } = list;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {filters}
        <Select aria-label={t('period')} value={period} onChange={(e) => list.setPeriod(e.target.value as Period)} className="w-auto min-w-36">
          {PERIODS.map((p) => (
            <option key={p} value={p}>
              {t(`periods.${p}`)}
            </option>
          ))}
        </Select>
        {period === 'custom' && (
          <>
            <Input type="datetime-local" aria-label={t('from')} title={t('from')} className="w-auto" value={range.from} onChange={(e) => list.setRange({ ...range, from: e.target.value })} />
            <Input type="datetime-local" aria-label={t('to')} title={t('to')} className="w-auto" value={range.to} onChange={(e) => list.setRange({ ...range, to: e.target.value })} />
          </>
        )}
        {canExport && (
          <span className="ml-auto flex gap-2">
            {(['csv', 'json'] as const).map((format) => (
              <Button key={format} variant="outline" size="sm" title={t('exportHint')} onClick={() => void list.download(format)}>
                <Download aria-hidden /> {t('export', { format: format.toUpperCase() })}
              </Button>
            ))}
          </span>
        )}
      </div>
      {list.error && (
        <Alert variant="destructive" className="mb-4">
          {list.error}
        </Alert>
      )}
      <Card>
        {!data ? (
          <div className="grid gap-2 p-5">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-9" />
            ))}
          </div>
        ) : data.items.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{empty}</p>
        ) : (
          children
        )}
      </Card>
      {data && (list.page > 1 || data.nextCursor) && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm">
          <Button variant="outline" size="sm" disabled={list.page <= 1} onClick={list.previous}>
            {tc('previous')}
          </Button>
          <span className="text-muted-foreground">{t('pageNumber', { page: list.page })}</span>
          <Button variant="outline" size="sm" disabled={!data.nextCursor} onClick={list.next}>
            {tc('next')}
          </Button>
        </div>
      )}
    </>
  );
}

function CommonFilters<T>({ list, options, playerUuid, type }: { list: LogList<T>; options: LogFilterOptions | null; playerUuid?: string; type?: 'PAPER' }) {
  const t = useTranslations('logs');
  return (
    <>
      {!playerUuid && <Input className="w-52" placeholder={t('playerFilter')} aria-label={t('playerFilter')} value={list.filters.player ?? ''} onChange={(e) => list.set('player', e.target.value)} />}
      <FilterSelect label={t('server')} all={t('allServers')} value={list.filters.server ?? ''} onChange={(v) => list.set('server', v)}>
        {options?.servers.filter((s) => !type || s.type === type).map((s) => <option key={s.name}>{s.name}</option>)}
      </FilterSelect>
      <FilterSelect label={t('group')} all={t('allGroups')} value={list.filters.group ?? ''} onChange={(v) => list.set('group', v)}>
        {options?.groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
        <option value={UNGROUPED}>{t('ungrouped')}</option>
      </FilterSelect>
    </>
  );
}

function Time({ at }: { at: string }) {
  const format = useFormatter();
  return (
    <time className="whitespace-nowrap text-muted-foreground" dateTime={at}>
      {format.dateTime(new Date(at), { dateStyle: 'medium', timeStyle: 'medium' })}
    </time>
  );
}

/** Searchable chat history: the whole network, or one player (profile tab). */
export function ChatLogs({ playerUuid }: { playerUuid?: string }) {
  const t = useTranslations('logs');
  const { can } = useAuth();
  const options = useLogOptions();
  const fixed = useMemo((): Record<string, string> => (playerUuid ? { player: playerUuid } : {}), [playerUuid]);
  const list = useLogList<ChatLogEntry>('/monitoring/chat', fixed);

  return (
    <div>
      {options && !options.chat.enabled && <LoggingDisabledNotice kind="chat" />}
      <LogFrame
        list={list}
        canExport={can(PERMISSIONS.MONITORING_CHAT_EXPORT)}
        empty={t('chatEmpty')}
        filters={
          <>
            <Input className="w-52" placeholder={t('messageFilter')} aria-label={t('messageFilter')} value={list.filters.q ?? ''} onChange={(e) => list.set('q', e.target.value)} />
            <CommonFilters list={list} options={options} playerUuid={playerUuid} type="PAPER" />
            <FilterSelect label={t('status')} all={t('allStatuses')} value={list.filters.status ?? ''} onChange={(v) => list.set('status', v)}>
              {CHAT_LOG_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`chatStatus.${s}`)}
                </option>
              ))}
            </FilterSelect>
          </>
        }
      >
        <ChatTable items={list.data?.items ?? []} hidePlayer={Boolean(playerUuid)} />
      </LogFrame>
    </div>
  );
}

function ChatTable({ items, hidePlayer }: { items: ChatLogEntry[]; hidePlayer?: boolean }) {
  const t = useTranslations('logs');
  return (
    <Table>
      <THead>
        <TR>
          {!hidePlayer && <TH>{t('player')}</TH>}
          <TH>{t('message')}</TH>
          <TH>{t('server')}</TH>
          <TH>{t('time')}</TH>
          <TH>{t('status')}</TH>
        </TR>
      </THead>
      <TBody>
        {items.map((e) => (
          <TR key={e.id}>
            {!hidePlayer && (
              <TD>
                <Who uuid={e.playerUuid} name={e.username} />
              </TD>
            )}
            <TD>
              <Message entry={e} />
            </TD>
            <TD>
              <Server name={e.server} group={e.group} />
            </TD>
            <TD>
              <Time at={e.at} />
            </TD>
            <TD>
              <ChatStatus entry={e} />
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

const LIVE_FETCH_MS = 1_000;

/** Live view: the event stream only says "something new"; messages are fetched with the viewer's permission. */
export function LiveChat() {
  const t = useTranslations('logs');
  const te = useTranslations('errors');
  const [entries, setEntries] = useState<ChatLogEntry[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const newest = useRef<string | null>(null);
  const busy = useRef(false);
  const again = useRef(false);

  const load = useCallback(async () => {
    // At most one request at a time and one per second, however busy the chat is.
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      const { items } = await api<{ items: ChatLogEntry[] }>(`/monitoring/chat/live${newest.current ? `?after=${newest.current}` : ''}`);
      setEntries((current) => {
        const merged = mergeLive(current ?? [], items);
        newest.current = newestId(merged);
        return merged;
      });
      setError(null);
      setDisabled(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'LIVE_CHAT_DISABLED') setDisabled(true);
      else setError(te(errorKey(err)));
    }
    setTimeout(() => {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void load();
      }
    }, LIVE_FETCH_MS);
  }, [te]);

  useEffect(() => {
    if (!paused) {
      setWaiting(false);
      void load();
    }
  }, [paused, load]);
  // Polling covers interrupted streams; the browser reconnects the stream itself.
  const connected = useLiveRefresh(['chat.logged'], () => (paused ? setWaiting(true) : void load()), 10_000);

  if (disabled) return <Alert>{t('liveDisabled')}</Alert>;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <Badge variant={paused ? 'muted' : connected ? 'default' : 'warning'}>
          <StatusDot state={paused || !connected ? 'pending' : 'up'} /> {paused ? t('livePaused') : connected ? t('liveConnected') : t('liveReconnecting')}
        </Badge>
        <span className="text-muted-foreground">{t('liveBuffer', { count: entries?.length ?? 0, max: LIVE_BUFFER })}</span>
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => setPaused(!paused)}>
          {paused ? <Play aria-hidden /> : <Pause aria-hidden />} {paused ? t('resume') : t('pause')}
        </Button>
      </div>
      {error && (
        <Alert variant="destructive" className="mb-4">
          {error}
        </Alert>
      )}
      {paused && waiting && <Alert className="mb-4">{t('liveWaiting')}</Alert>}
      <Card>
        {entries === null ? !error && <Skeleton className="m-5 h-32" /> : entries.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t('liveEmpty')}</p> : <ChatTable items={entries} />}
      </Card>
    </div>
  );
}

function CommandText({ entry }: { entry: CommandLogEntry }) {
  return (
    <code className="block min-w-40 max-w-prose break-words font-mono text-xs [overflow-wrap:anywhere]">
      /{entry.command}
      {entry.arguments && ` ${entry.arguments}`}
    </code>
  );
}

/** Searchable command history: the whole network, or one player (profile tab). */
export function CommandLogs({ playerUuid }: { playerUuid?: string }) {
  const t = useTranslations('logs');
  const { can } = useAuth();
  const options = useLogOptions();
  const fixed = useMemo((): Record<string, string> => (playerUuid ? { player: playerUuid } : {}), [playerUuid]);
  const list = useLogList<CommandLogEntry>('/monitoring/commands', fixed);
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <div>
      {options && !options.commands.enabled && <LoggingDisabledNotice kind="commands" />}
      <LogFrame
        list={list}
        canExport={can(PERMISSIONS.MONITORING_COMMANDS_EXPORT)}
        empty={t('commandsEmpty')}
        filters={
          <>
            <Input className="w-44" placeholder={t('commandFilter')} aria-label={t('commandFilter')} value={list.filters.command ?? ''} onChange={(e) => list.set('command', e.target.value)} />
            <Input className="w-44" placeholder={t('textFilter')} aria-label={t('textFilter')} value={list.filters.q ?? ''} onChange={(e) => list.set('q', e.target.value)} />
            <CommonFilters list={list} options={options} playerUuid={playerUuid} />
            <FilterSelect label={t('source')} all={t('allSources')} value={list.filters.source ?? ''} onChange={(v) => list.set('source', v)}>
              {COMMAND_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {t(`sources.${s}`)}
                </option>
              ))}
            </FilterSelect>
            {!playerUuid && (
              <FilterSelect label={t('executorType')} all={t('allExecutors')} value={list.filters.executorType ?? ''} onChange={(v) => list.set('executorType', v)}>
                {EXECUTOR_TYPES.map((s) => (
                  <option key={s} value={s}>
                    {t(`executors.${s}`)}
                  </option>
                ))}
              </FilterSelect>
            )}
            <FilterSelect label={t('status')} all={t('allStatuses')} value={list.filters.status ?? ''} onChange={(v) => list.set('status', v)}>
              {COMMAND_LOG_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`commandStatus.${s}`)}
                </option>
              ))}
            </FilterSelect>
          </>
        }
      >
        <Table>
          <THead>
            <TR>
              {!playerUuid && <TH>{t('executor')}</TH>}
              <TH>{t('command')}</TH>
              <TH>{t('server')}</TH>
              <TH>{t('source')}</TH>
              <TH>{t('time')}</TH>
              <TH>{t('status')}</TH>
            </TR>
          </THead>
          <TBody>
            {list.data?.items.map((e) => (
              <TR key={e.id} className="cursor-pointer" onClick={() => setSelected(e.id)}>
                {!playerUuid && (
                  <TD>
                    <Who uuid={e.executorUuid} name={e.executorName} type={e.executorType} />
                  </TD>
                )}
                <TD>
                  <button type="button" className="rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={t('details')} onClick={() => setSelected(e.id)}>
                    <CommandText entry={e} />
                  </button>
                </TD>
                <TD>
                  <Server name={e.server} group={e.group} />
                </TD>
                <TD className="whitespace-nowrap">{t(`sources.${e.source}`)}</TD>
                <TD>
                  <Time at={e.at} />
                </TD>
                <TD>
                  <Badge variant={STATUS_VARIANT[e.status]} title={t(`commandStatusHint.${e.status}`)}>
                    {t(`commandStatus.${e.status}`)}
                  </Badge>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </LogFrame>
      <CommandDetails id={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

function CommandDetails({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useTranslations('logs');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const tm = useTranslations('moderation');
  const [entry, setEntry] = useState<CommandLogDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEntry(null);
    setError(null);
    if (!id) return;
    let active = true;
    api<CommandLogDetail>(`/monitoring/commands/${id}`)
      .then((e) => active && setEntry(e))
      .catch((err: unknown) => active && setError(te(errorKey(err))));
    return () => {
      active = false;
    };
  }, [id, te]);

  const row = (label: string, value: ReactNode) => (
    <div className="grid gap-1 border-b py-2 last:border-0 sm:grid-cols-[9rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
  return (
    <Dialog open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t('commandDetails')} closeLabel={tc('close')} className="max-h-[85dvh] overflow-y-auto">
        {error && <Alert variant="destructive">{error}</Alert>}
        {!entry && !error && <Skeleton className="h-48" />}
        {entry && (
          <dl className="text-sm">
            {row(t('executor'), <Who uuid={entry.executorUuid} name={entry.executorName} type={entry.executorType} />)}
            {row(t('executorType'), t(`executors.${entry.executorType}`))}
            {entry.executorUuid && row('UUID', <span className="font-mono text-xs">{entry.executorUuid}</span>)}
            {row(t('command'), <code className="font-mono text-xs">/{entry.command}</code>)}
            {row(
              t('arguments'),
              <>
                {entry.arguments ? <code className="break-words font-mono text-xs [overflow-wrap:anywhere]">{entry.arguments}</code> : t('noArguments')}
                {entry.redacted && <span className="mt-1 block text-xs text-muted-foreground">{t('redactedHint')}</span>}
              </>,
            )}
            {row(t('server'), <Server name={entry.server} group={entry.group} />)}
            {entry.instanceId && row(t('instance'), <span className="font-mono text-xs">{entry.instanceId}</span>)}
            {row(t('time'), <Time at={entry.at} />)}
            {row(t('source'), t(`sources.${entry.source}`))}
            {row(
              t('status'),
              <>
                <Badge variant={STATUS_VARIANT[entry.status]}>{t(`commandStatus.${entry.status}`)}</Badge>
                <span className="mt-1 block text-xs text-muted-foreground">{t(`commandStatusHint.${entry.status}`)}</span>
              </>,
            )}
            {entry.relatedPunishment &&
              row(
                t('relatedPunishment'),
                <Link href={`/moderation/${entry.relatedPunishment.id}`} className="text-link hover:underline">
                  {tm(`types.${entry.relatedPunishment.type}`)} · {entry.relatedPunishment.target.username} · {entry.relatedPunishment.reason}
                </Link>,
              )}
          </dl>
        )}
      </DialogContent>
    </Dialog>
  );
}
