import { fileURLToPath } from 'node:url';
import { capabilities, plan } from './plan.js';
import { fail } from './manifest.js';
export const cliPath = fileURLToPath(new URL('../bin/hprof.js', import.meta.url));
export function commandDescriptor(manifest, profile, agent = 'pi', mode = 'strict', forwarded = []) {
  if (!manifest.data.profiles[profile]) fail(`unknown profile: ${profile}`);
  if (!capabilities[agent]) fail(`unknown adapter: ${agent}`);
  plan(manifest, profile, agent, mode);
  return { executable: process.execPath, argv: [cliPath, 'run', manifest.file, profile, agent, mode, '--', ...forwarded], cwd: manifest.data.profiles[profile].cwd, shell: false };
}
export function harnessDescriptor(manifest, profile, agent, mode, surface, protocol = 'interactive') {
  if (!['orca', 'herdr', 't3'].includes(surface)) fail('surface must be orca, herdr or t3');
  if (!capabilities[agent]?.launch || mode === 'describe') fail('unsupported adapter has no runnable harness descriptor; use plan describe');
  if (!['interactive', 'rpc', 'json'].includes(protocol)) fail('protocol must be interactive, rpc or json');
  if (protocol !== 'interactive' && agent !== 'pi') fail('only Pi protocol descriptors established; other native protocols unverified');
  const forwarded = protocol === 'interactive' ? [] : ['--mode', protocol, '--no-session'];
  const command = commandDescriptor(manifest, profile, agent, mode, forwarded);
  return { surface, protocol, ...command, installation: 'manual executable/argv fields only; no bot/persona/plugin records modified', constraints: [
    'Fresh launches only; harness-supplied resume/root/discovery flags are refused.',
    'Orca real skill bundles remain real bundles; do not replace personas or masquerade skills as personas.',
    'Herdr terminal executable/argv fields may use interactive mode; no shell string required.',
    'T3 Binary path/Launch arguments or compatible command fields only. Provider may own mode/session args; verify compatibility before using. Existing-session/resume behavior unsupported.',
    'Descriptor emitted locally, not live-tested with Orca/Herdr/T3 provider integration; this does not modify their records.',
    protocol === 'interactive' ? 'Inherit terminal stdio.' : 'Protocol stdout reserved for native records; hprof emits no launch JSON.'
  ] };
}
export function instructions(manifest) {
  const rows = [
    '# Explicit Harness Profiles launches', '',
    'Ordinary sessions keep their existing native defaults. Only an explicitly spawned child uses curated profile configuration. Spawn only when requested by the operator and permitted by the current harness; this reference grants no delegation authority.',
    '', 'These are fresh-session commands, not resume/hot reload. Skill selection is not tool revocation, OS isolation or independent account identity. Pi supports explicit selection; Claude/Codex require deliberate degraded mode; Antigravity/Hermes/OMP launches are unsupported.', '',
    'Use literal executable/argv/cwd fields (no shell interpolation). Interactive children inherit stdio; Pi JSON/RPC must be chosen explicitly, and only that protocol may use child stdout. Native credentials are not copied; review the environment-name policy in hprof plan.', ''
  ];
  for (const [id, profile] of Object.entries(manifest.data.profiles).sort()) {
    rows.push(`## ${id}`, profile.purpose, '');
    for (const agent of Object.keys(manifest.data.targets).sort()) {
      const capability = capabilities[agent];
      if (!capability.launch) { rows.push(`${agent}: unsupported — use hprof plan describe for limitations.`, ''); continue; }
      const mode = capability.selection === 'strict' ? 'strict' : 'degraded';
      rows.push(`### ${agent} (${mode})`, '```json', JSON.stringify(commandDescriptor(manifest, id, agent, mode), null, 2), '```', '');
    }
  }
  rows.push('## Opt-in inclusion (never installed automatically)', '',
    '- Pi ordinary session: pass `--append-system-prompt /absolute/path/to/export.md` to your ordinary Pi command; do not replace its discovery/root flags.',
    '- Claude ordinary session: an operator may add an `@/absolute/path/to/export.md` reference in the applicable CLAUDE.md; review native scope/import behavior.',
    '- Codex/other ordinary sessions: explicitly ask the agent to read this file, or add a read instruction in the applicable native AGENTS.md. This is a reference, not a claim of native @import support.',
    '- Include at the actual session scope. A sibling repository instruction file is not inherited. Never overwrite existing native instructions with this export.', '');
  return rows.join('\n');
}
