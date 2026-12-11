import fs from 'node:fs';
import path from 'node:path';
import { resolve, digest, fail, inside, identifier } from './manifest.js';

export function canonicalPath(input) {
  let existing = path.resolve(input); const tail = [];
  while (!fs.existsSync(existing)) { tail.unshift(path.basename(existing)); const parent = path.dirname(existing); if (parent === existing) fail('no existing path ancestor'); existing = parent; }
  return path.join(fs.realpathSync(existing), ...tail);
}

export const capabilities = Object.freeze({
  pi: { selection: 'strict', launch: true, rootControl: 'PI_CODING_AGENT_DIR', limitations: ['Exact skills only, not a security boundary or account isolation.', 'Fresh sessions only; extensions, MCP, ambient context, prompts and themes disabled.', 'Requires Pi supporting --no-skills/--skill and --no-approve (tested 1.4.0).'] },
  claude: { selection: 'degraded', launch: true, rootControl: 'CLAUDE_CONFIG_DIR', limitations: ['Private config root and explicit settings/source controls; project/plugin skills may still load.', 'Selected canonical link paths are appended instructions, NOT a native skill discovery allowlist.', 'No strict skill allowlist or verified independent identity.'] },
  codex: { selection: 'degraded', launch: true, rootControl: 'CODEX_HOME', limitations: ['Private CODEX_HOME for config/state, not HOME; home/project/system skills may still load.', 'Selected canonical link paths are developer_instructions references, NOT a native discovery allowlist.', 'No strict skill allowlist or verified independent identity.'] },
  antigravity: { selection: 'unsupported', launch: false, rootControl: null, limitations: ['No established native root/skill launch contract; descriptor only.'] },
  hermes: { selection: 'unsupported', launch: false, rootControl: null, limitations: ['Hide/default-visible behavior is not a strict allowlist; launch unsupported.'] },
  omp: { selection: 'unsupported', launch: false, rootControl: null, limitations: ['Native discovery/root guarantees not established; launch unsupported.'] }
});
export function viewContext(manifest, profileId, agent = 'pi') {
  identifier(profileId);
  if (!Object.hasOwn(manifest.data.profiles, profileId)) fail(`unknown profile: ${profileId}`);
  if (!Object.hasOwn(capabilities, agent)) fail(`unknown adapter: ${agent}`);
  const stateRoot = canonicalPath(manifest.data.stateRoot);
  for (const source of Object.values(manifest.data.sources)) {
    for (const dir of [source.root, source.draftRoot].filter(Boolean)) {
      const real = canonicalPath(dir);
      if (inside(real, stateRoot) || inside(stateRoot, real)) fail('state root must be disjoint from canonical sources/drafts');
    }
  }
  return { manifest: manifest.file, profile: profileId, agent, stateRoot, privateRoot: path.join(stateRoot, 'profiles', profileId, agent, 'native'), viewRoot: path.join(stateRoot, 'profiles', profileId, agent, 'generations') };
}
export function plan(manifest, profileId, agent = 'pi', mode = 'strict') {
  identifier(profileId);
  const context = viewContext(manifest, profileId, agent);
  const capability = capabilities[agent];
  if (!['strict', 'degraded', 'describe'].includes(mode)) fail('mode must be strict, degraded or describe');
  if (mode === 'strict' && capability.selection !== 'strict') fail(`${agent}: strict selection unsupported; explicitly request degraded or describe`);
  if (mode === 'degraded' && !capability.launch) fail(`${agent}: launch unsupported; use describe`);
  const selection = resolve(manifest, profileId);
  const target = manifest.data.targets[agent];
  if (!target) fail(`missing local target binding: ${agent}`);
  const { stateRoot, privateRoot, viewRoot } = context;
  if (!fs.statSync(selection.cwd).isDirectory()) fail('profile cwd must be a local directory');
  const settings = agent === 'pi' ? { packages: [], skills: [], extensions: [], prompts: [], themes: [], enableInstallTelemetry: false, enableAnalytics: false, defaultProjectTrust: 'never', ...(manifest.data.profiles[profileId].settings?.pi ?? {}) } : agent === 'claude' ? { permissions: { additionalDirectories: [] } } : {};
  const result = {
    version: 1, manifest: manifest.file, manifestFingerprint: manifest.fingerprint, profile: profileId, agent, mode,
    capability, stateRoot, privateRoot, viewRoot, cwd: selection.cwd,
    executable: target.executable, prefixArgs: target.prefixArgs ?? [], selected: selection.selected,
    settings, nativeControls: agent === 'pi' ? ['explicit --skill paths', '--no-skills', '--no-extensions', '--no-mcp', '--no-approve', '--no-context-files', '--no-prompt-templates', '--no-themes'] : agent === 'claude' ? ['--settings <generation/settings.json>', '--setting-sources user', '--append-system-prompt <selected-reference-text>'] : agent === 'codex' ? ['-c developer_instructions=<selected-reference-text>; generated settings.json is hprof metadata, NOT Codex config.toml'] : [], environment: { policy: 'minimal-platform-plus-explicit-names', inheritedNames: target.env, rootVariable: capability.rootControl, credentialFiles: 'never read or copied; native child may use its own root and explicitly inherited env', values: 'not recorded' },
    observations: { source: 'current on-disk SKILL.md and canonical realpaths', upstream: 'unknown; not checked', nativePrecedence: agent === 'pi' ? 'documented explicit discovery controls; see native receipt for executed version' : 'unverified; not strict', identity: 'unverified', baseline: 'no source revision baseline maintained' }
  };
  return { ...result, id: digest(result) };
}
