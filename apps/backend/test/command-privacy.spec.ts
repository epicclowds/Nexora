import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CommandPrivacyRules, redactChatMessage, redactCommand, splitCommand } from '@mnm/shared-types';
import { describe, expect, it } from 'vitest';

// The same vectors run against the Java implementation (CommandPrivacyTest).
const vectors = JSON.parse(readFileSync(join(__dirname, '../../../packages/shared-types/test-vectors/command-privacy.json'), 'utf8')) as {
  rules: CommandPrivacyRules;
  commands: { line: string; name: string; arguments: string | null }[];
  chat: { message: string; expected: string }[];
};

describe('command privacy', () => {
  it.each(vectors.commands)('$line', ({ line, name, arguments: expected }) => {
    const { name: rawName, arguments: rawArguments } = splitCommand(line);
    const result = redactCommand(rawName, rawArguments, vectors.rules);
    expect([result.name, result.arguments]).toEqual([name, expected]);
    // Applying the rules again (plugin first, backend second) changes nothing.
    expect(redactCommand(result.name, result.arguments, vectors.rules)).toMatchObject({ name, arguments: expected });
  });

  it.each(vectors.chat)('chat: $message', ({ message, expected }) => {
    expect(redactChatMessage(message).message).toBe(expected);
    expect(redactChatMessage(expected).message).toBe(expected);
  });

  it('cannot be weakened by approving a built-in sensitive command', () => {
    const rules: CommandPrivacyRules = { argumentPolicy: 'APPROVED_ONLY', fullArgumentCommands: ['login', 'msg', 'nexora'], sensitiveCommands: [] };
    expect(redactCommand('login', 'hunter2', rules).arguments).toBe('[REDACTED]');
    expect(redactCommand('msg', 'Steve hi', rules).arguments).toBe('[REDACTED]');
    expect(redactCommand('nexora', 'link CODE', rules).arguments).toBe('link [REDACTED]');
  });

  it('records names only with the NAME_ONLY policy', () => {
    expect(redactCommand('ban', 'Steve 1', { ...vectors.rules, argumentPolicy: 'NAME_ONLY' }).arguments).toBe('[REDACTED]');
  });
});
