import { describe, expect, it } from 'vitest';
import { deploymentExample, environmentVariables, generateTemplateConfig, type CloudTemplateOptions } from './cloud-config';

const base: CloudTemplateOptions = {
  kind: 'PAPER',
  backendUrl: 'https://nexora.example.com',
  provider: 'CLOUDNET',
  group: 'Lobby',
  enrollmentKey: 'nxe_abc.secret',
  keyInConfig: false,
  language: 'en-US',
};
const props = (text: string) =>
  Object.fromEntries(
    text
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );

describe('cloud template config', () => {
  it('is identical for every instance: no token, no instance name', () => {
    const p = props(generateTemplateConfig(base, new Date(0)));
    expect(p['cloud-mode']).toBe('dynamic');
    expect(p['cloud-provider']).toBe('cloudnet');
    expect(p['cloud-group']).toBe('Lobby');
    expect(p['registration-token']).toBe('');
    expect(p['cloud-server-name']).toBe('');
    expect(p['backend-url']).toBe('https://nexora.example.com');
  });

  it('keeps the key out of the file unless asked', () => {
    expect(generateTemplateConfig(base)).not.toContain('nxe_abc.secret');
    expect(environmentVariables(base)).toContainEqual(['NEXORA_ENROLLMENT_KEY', 'nxe_abc.secret']);
    const inFile = { ...base, keyInConfig: true };
    expect(props(generateTemplateConfig(inFile))['cloud-enrollment-key']).toBe('nxe_abc.secret');
    expect(environmentVariables(inFile).map(([k]) => k)).not.toContain('NEXORA_ENROLLMENT_KEY');
  });

  it('cannot inject properties through the group name', () => {
    const p = props(generateTemplateConfig({ ...base, group: 'Lobby\ncloud-mode=off' }));
    expect(p['cloud-mode']).toBe('dynamic');
  });

  it('asks generic deployments for a per-instance name and id', () => {
    const vars = environmentVariables({ ...base, provider: 'GENERIC' }).map(([k]) => k);
    expect(vars).toEqual(expect.arrayContaining(['NEXORA_SERVER_NAME', 'NEXORA_INSTANCE_ID']));
    expect(environmentVariables(base).map(([k]) => k)).not.toContain('NEXORA_SERVER_NAME');
    expect(deploymentExample({ ...base, provider: 'SIMPLECLOUD' }, '1.5.0')).toContain('SIMPLECLOUD_UNIQUE_ID');
  });
});
