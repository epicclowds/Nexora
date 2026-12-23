/** Chat and command logging: values shared by backend, dashboard and (as strings) the plugins. */

/**
 * PROCESSED: the server's chat event finished without being cancelled – that is
 * not proof that other players saw the message. UNKNOWN: reported by an
 * integration that does not know.
 */
export const CHAT_LOG_STATUSES = ['PROCESSED', 'CANCELLED', 'UNKNOWN'] as const;
export type ChatLogStatus = (typeof CHAT_LOG_STATUSES)[number];

export const EXECUTOR_TYPES = ['PLAYER', 'CONSOLE', 'PLUGIN', 'REMOTE'] as const;
export type ExecutorType = (typeof EXECUTOR_TYPES)[number];

/** Where the command was observed. Set by the backend from the reporting server's type. */
export const COMMAND_SOURCES = ['PROXY', 'SERVER'] as const;
export type CommandSource = (typeof COMMAND_SOURCES)[number];

/**
 * UNKNOWN: the attempt was seen, its outcome is not observable (backend servers).
 * HANDLED: the proxy ran the command handler – not proof that the action succeeded.
 * FAILED: syntax error or exception. DENIED: blocked before execution.
 */
export const COMMAND_LOG_STATUSES = ['UNKNOWN', 'HANDLED', 'FAILED', 'DENIED'] as const;
export type CommandLogStatus = (typeof COMMAND_LOG_STATUSES)[number];

/** Pseudo group id: servers that belong to no group. */
export const UNGROUPED = 'ungrouped';
export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const MAX_LOG_RETENTION_DAYS = 365;
export const MIN_CHAT_LENGTH = 32;
export const MAX_CHAT_LENGTH = 1000;
