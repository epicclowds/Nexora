/**
 * Privacy rules for command logging. The Minecraft plugins apply them before an
 * entry leaves the server (dev.mnm.plugin.log.CommandPrivacy) and the backend
 * applies them again before storing it. Both implementations are checked
 * against test-vectors/command-privacy.json.
 */

export const REDACTED = '[REDACTED]';
export const MAX_COMMAND_NAME = 64;
export const MAX_COMMAND_ARGUMENTS = 512;

/** Arguments are never recorded. Built in: settings can add commands but not remove these. */
export const ALWAYS_REDACTED_COMMANDS: readonly string[] = [
  // Authentication, two-factor codes and account recovery
  '2fa', 'auth', 'authme', 'captcha', 'changepass', 'changepassword', 'changepw', 'email', 'forgotpassword', 'l', 'log', 'login', 'logpass',
  'otp', 'pass', 'password', 'passwd', 'pin', 'recover', 'recovery', 'reg', 'register', 'resetpassword', 'setpassword', 'token', 'totp', 'unregister', 'verify',
  // Private messages and mail
  'channel', 'dm', 'emsg', 'epm', 'er', 'etell', 'ewhisper', 'm', 'mail', 'message', 'msg', 'p', 'party', 'pc', 'pm', 'r', 'reply', 't', 'teammsg', 'tell', 'tm', 'w', 'whisper',
];

/** Subcommands whose arguments are never recorded, even when the command is approved ("nexora link"). */
export const ALWAYS_REDACTED_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  nexora: ['link'],
  nm: ['link'],
  networkmanager: ['link'],
};

/** Commands recorded with their arguments by default (administrators can change this list). */
export const DEFAULT_FULL_ARGUMENT_COMMANDS: readonly string[] = [
  'ban', 'unban', 'tempban', 'mute', 'unmute', 'tempmute', 'kick', 'warn', 'history', 'check', 'editban', 'editmute',
  'nexora', 'nm', 'networkmanager', 'ban-ip', 'pardon', 'pardon-ip', 'whitelist', 'op', 'deop',
  'gamemode', 'gamerule', 'give', 'clear', 'kill', 'tp', 'teleport', 'time', 'weather', 'difficulty', 'effect', 'enchant', 'xp',
  'spawn', 'hub', 'lobby', 'server',
];

export type ArgumentPolicy = 'APPROVED_ONLY' | 'NAME_ONLY';

export interface CommandPrivacyRules {
  argumentPolicy: ArgumentPolicy;
  /** Approved for full-argument logging. */
  fullArgumentCommands: readonly string[];
  /** Additional commands whose arguments are always redacted (wins over the approved list). */
  sensitiveCommands: readonly string[];
}

export interface RedactedCommand {
  /** Lower-case, without the leading slash; keeps a plugin namespace ("essentials:tp"). */
  name: string;
  /** Null when the command was sent without arguments. */
  arguments: string | null;
  redacted: boolean;
}

const SECRET_WORD = /^-{0,2}(password|passwd|passphrase|pass|pwd|secret|token|api[-_]?key|key|auth|credentials?|recovery(?:[-_]?code)?|otp|pin|code)[:=]?$/i;
const SECRET_ASSIGNMENT = /(password|passwd|pwd|secret|token|api[-_]?key|credential|auth)[^=:\s]{0,16}[=:]./i;
const URL_CREDENTIALS = /[a-z][a-z0-9+.-]*:\/\/[^\s/@]*:[^\s/@]*@/i;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/;
const KNOWN_TOKEN = /(nxe_|mnm_|ghp_|github_pat_|sk-|sk_|xox[a-z]-)[A-Za-z0-9]/;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const LONG_TOKEN = /^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9+/_=-]{24,}$/;

function looksSecret(argument: string): boolean {
  if (UUID.test(argument)) return false;
  return SECRET_ASSIGNMENT.test(argument) || URL_CREDENTIALS.test(argument) || JWT.test(argument) || KNOWN_TOKEN.test(argument) || LONG_TOKEN.test(argument);
}

/** Lower-case name without leading slashes and control characters. */
export function normalizeCommandName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.trim().replace(/^\/+/, '').replace(/[\u0000-\u001f\u007f\u00a7]/g, '').toLowerCase().slice(0, MAX_COMMAND_NAME);
}

/** "authme:login" → "login": rules always apply to the bare name. */
export function bareCommandName(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1);
}

function includesCommand(list: readonly string[], name: string): boolean {
  const bare = bareCommandName(name);
  return list.some((entry) => entry === name || entry === bare);
}

/** Splits "/ban Steve 1" into name and arguments. */
export function splitCommand(line: string): { name: string; arguments: string } {
  const trimmed = line.trim().replace(/^\/+\s*/, '');
  const space = trimmed.search(/\s/);
  return space < 0 ? { name: normalizeCommandName(trimmed), arguments: '' } : { name: normalizeCommandName(trimmed.slice(0, space)), arguments: trimmed.slice(space + 1).trim() };
}

/** Applies the privacy rules. Idempotent: an already redacted command stays as it is. */
export function redactCommand(rawName: string, rawArguments: string | null | undefined, rules: CommandPrivacyRules): RedactedCommand {
  const name = normalizeCommandName(rawName);
  // eslint-disable-next-line no-control-regex
  const args = (rawArguments ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!args) return { name, arguments: null, redacted: false };
  const hidden: RedactedCommand = { name, arguments: REDACTED, redacted: true };
  if (includesCommand(ALWAYS_REDACTED_COMMANDS, name) || includesCommand(rules.sensitiveCommands, name)) return hidden;
  const parts = args.split(/\s+/);
  const subcommands = ALWAYS_REDACTED_SUBCOMMANDS[bareCommandName(name)];
  if (subcommands?.includes(parts[0].toLowerCase())) {
    return parts.length === 1 ? { name, arguments: parts[0].toLowerCase(), redacted: false } : { name, arguments: `${parts[0].toLowerCase()} ${REDACTED}`, redacted: true };
  }
  if (rules.argumentPolicy !== 'APPROVED_ONLY' || !includesCommand(rules.fullArgumentCommands, name)) return hidden;

  const out: string[] = [];
  let redacted = false;
  for (const part of parts) {
    if (part === REDACTED || looksSecret(part)) {
      out.push(REDACTED);
      redacted = true;
      continue;
    }
    out.push(part);
    // "… password hunter2": everything after the keyword is hidden.
    if (SECRET_WORD.test(part) && out.length < parts.length) {
      out.push(REDACTED);
      redacted = true;
      break;
    }
  }
  return { name, arguments: out.join(' ').slice(0, MAX_COMMAND_ARGUMENTS), redacted };
}

const CHAT_CREDENTIALS = /^\s*[/.,!\\7&-]{0,2}\s*(login|register|reg|changepassword|changepass|2fa|totp)\s+\S/i;

/**
 * Login commands typed as chat by mistake ("7login secret", "login secret").
 * Returns the message with everything after the command word removed.
 */
export function redactChatMessage(message: string): { message: string; redacted: boolean } {
  const match = CHAT_CREDENTIALS.exec(message);
  if (!match) return { message, redacted: false };
  return { message: `${match[1].toLowerCase()} ${REDACTED}`, redacted: true };
}
