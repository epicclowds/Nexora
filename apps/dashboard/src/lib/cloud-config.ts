/**
 * Template configuration for dynamic cloud servers (Settings → Minecraft
 * integration → Cloud templates). Everything generated here is identical for
 * every instance of a template: instance names and ids come from the cloud
 * system at runtime and are never written into template files. Runs in the
 * browser – the enrollment key only leaves the page as a downloaded file or
 * copied text.
 */
import { configPath, defaultOptions, generateConfig, type PluginKind } from './plugin-config';

export type CloudProvider = 'GENERIC' | 'CLOUDNET' | 'SIMPLECLOUD';

export interface CloudTemplateOptions {
  kind: PluginKind;
  backendUrl: string;
  provider: CloudProvider;
  group: string;
  /** Empty = placeholder (the key is supplied as an environment variable). */
  enrollmentKey: string;
  /** Write the key into config.properties instead of an environment variable. */
  keyInConfig: boolean;
  language: string;
}

const KEY_PLACEHOLDER = '<enrollment key>';
const single = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

/** config.properties for the template (no registration token, no instance name). */
export function generateTemplateConfig(o: CloudTemplateOptions, generatedAt = new Date()): string {
  const base = generateConfig({ ...defaultOptions(o.kind, o.backendUrl), language: o.language }, generatedAt).replace(
    /^# Single-use registration token[\s\S]*?^registration-token=.*$/m,
    '# Dynamic instances register with the enrollment key below; no registration token.\nregistration-token=',
  );
  const provider = o.provider === 'GENERIC' ? 'generic' : o.provider === 'CLOUDNET' ? 'cloudnet' : 'simplecloud';
  const lines = [
    '',
    '# --- Cloud systems (dynamic servers) ----------------------------------',
    '# Same file for every instance of this template. The instance name and id come',
    '# from the cloud system at runtime – do not add them here.',
    'cloud-mode=dynamic',
    `cloud-provider=${provider}`,
    `cloud-group=${single(o.group)}`,
    o.keyInConfig ? '# Enrollment key of the group (keep this file private).' : '# Enrollment key: set the NEXORA_ENROLLMENT_KEY environment variable instead.',
    `cloud-enrollment-key=${o.keyInConfig ? single(o.enrollmentKey || KEY_PLACEHOLDER) : ''}`,
    'cloud-server-name=',
    '',
  ];
  return base.trimEnd() + '\n' + lines.join('\n');
}

/** Environment variables per provider (values that are static for the template). */
export function environmentVariables(o: CloudTemplateOptions): [string, string][] {
  const vars: [string, string][] = [];
  if (!o.keyInConfig) vars.push(['NEXORA_ENROLLMENT_KEY', o.enrollmentKey || KEY_PLACEHOLDER]);
  vars.push(['NEXORA_SERVER_GROUP', o.group]);
  if (o.provider === 'GENERIC') {
    vars.push(['NEXORA_SERVER_NAME', '<unique name of the instance, e.g. Lobby-3>']);
    vars.push(['NEXORA_INSTANCE_ID', '<unique id of the process, e.g. a container id>']);
  }
  return vars;
}

/** Which identity values come from where (shown next to the generator). */
export function runtimeSources(provider: CloudProvider): {
  name: string;
  instanceId: string;
  group: string;
  template: string;
} {
  switch (provider) {
    case 'CLOUDNET':
      return {
        name: 'CloudNet service name (.wrapper/wrapper.json)',
        instanceId: 'CloudNet service unique id',
        group: 'CloudNet task (or cloud-group)',
        template: 'CloudNet template prefix/name',
      };
    case 'SIMPLECLOUD':
      return {
        name: 'SIMPLECLOUD_SERVER_NAME',
        instanceId: 'SIMPLECLOUD_UNIQUE_ID',
        group: 'SIMPLECLOUD_GROUP (or cloud-group)',
        template: 'NEXORA_TEMPLATE (optional)',
      };
    default:
      return {
        name: 'NEXORA_SERVER_NAME',
        instanceId: 'NEXORA_INSTANCE_ID',
        group: 'NEXORA_SERVER_GROUP (or cloud-group)',
        template: 'NEXORA_TEMPLATE (optional)',
      };
  }
}

/** Short setup example per provider (Markdown, English like all generated files). */
export function deploymentExample(o: CloudTemplateOptions, version: string): string {
  const jar = `Nexora-${o.kind === 'VELOCITY' ? 'Velocity' : 'Paper'}-${version}.jar`;
  const folder = configPath(o.kind).replace(/\/config\.properties$/, '');
  const env = environmentVariables(o)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const common = [`1. Put \`${jar}\` into the template's \`plugins/\` folder.`, `2. Put the generated \`config.properties\` into \`${folder}/\` of the template.`];
  switch (o.provider) {
    case 'CLOUDNET':
      return [
        `# CloudNet – group "${o.group}"`,
        '',
        ...common,
        `3. Use the CloudNet task "${o.group}" (or set cloud-group). Name, unique id and template are read from \`.wrapper/wrapper.json\` of each service.`,
        '4. Provide the enrollment key to the task, e.g. as an environment variable of the task:',
        '',
        '```',
        env,
        '```',
        '',
        '5. Start services. Every service registers as its own instance (e.g. Lobby-1, Lobby-2).',
      ].join('\n');
    case 'SIMPLECLOUD':
      return [
        `# SimpleCloud – group "${o.group}"`,
        '',
        ...common,
        '3. SimpleCloud sets SIMPLECLOUD_SERVER_NAME, SIMPLECLOUD_GROUP and SIMPLECLOUD_UNIQUE_ID for every server.',
        "4. Add the enrollment key to the group's environment:",
        '',
        '```',
        env,
        '```',
        '',
        '5. Start servers of the group; each registers as its own instance.',
      ].join('\n');
    default:
      return [
        `# Generic / Docker / Pterodactyl – group "${o.group}"`,
        '',
        ...common,
        '3. Start every instance with these environment variables (name and id differ per instance):',
        '',
        '```',
        env,
        '```',
        '',
        'Docker example:',
        '',
        '```',
        `docker run -e NEXORA_ENROLLMENT_KEY=… -e NEXORA_SERVER_GROUP=${o.group} -e NEXORA_SERVER_NAME=${o.group}-1 -e NEXORA_INSTANCE_ID=$(uuidgen) …`,
        '```',
      ].join('\n');
  }
}
