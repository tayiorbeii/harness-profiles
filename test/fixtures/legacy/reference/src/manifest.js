import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';

export function fail(message) { throw new Error(message); }
export const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}: expected object`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${label}: unknown field ${key}`);
}
export function identifier(value) {
  if (typeof value !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 64) fail(`unsafe identifier: ${String(value)}`);
  return value;
}
export function text(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value)) fail(`${label}: expected nonempty single-line string`);
  return value;
}
function ids(value, label) {
  if (!Array.isArray(value)) fail(`${label}: expected explicit array`);
  value.forEach(identifier);
  if (new Set(value).size !== value.length) fail(`${label}: duplicate identifier`);
}
export function absolute(value, label) {
  text(value, label);
  if (!path.isAbsolute(value) || value.split(/[\\/]/).includes('..')) fail(`${label}: expected machine-local absolute path without traversal`);
  return path.resolve(value);
}
export function inside(root, child) {
  const relative = path.relative(root, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
export function resource(root, relative) {
  text(relative, 'resource path');
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).some(p => p === '..' || p === '.' || p === '') || relative.includes('\\')) fail('unsafe relative resource path');
  const resolved = fs.realpathSync(path.join(root, relative));
  if (!inside(fs.realpathSync(root), resolved)) fail('resource escapes canonical root');
  return resolved;
}
function skillFrontmatter(body) {
  // Pi1.4's BOM/newline normalization and first closing-prefix boundary;
  // require standard standalone delimiters rather than accepting ambiguous framing.
  const normalized = body.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const end = normalized.indexOf('\n---', 3);
  if (!normalized.startsWith('---\n') || end < 0 || normalized.slice(end + 1).split('\n', 1)[0] !== '---') fail('malformed skill frontmatter delimiters');
  let front;
  try {
    // Same yaml2.9 parser/default data semantics as Pi1.4. `error` suppresses
    // warnings without disabling parse errors (`silent` would disable them).
    front = parseYaml(normalized.slice(4, end), { logLevel: 'error', prettyErrors: false });
  } catch { fail('malformed skill YAML frontmatter'); }
  if (!front || typeof front !== 'object' || Array.isArray(front)) fail('skill frontmatter must be a mapping');
  if (typeof front.description !== 'string' || !front.description.trim()) fail('description must be a nonempty string after YAML decoding');
  return front;
}
export function readSkill(directory) {
  if (!fs.statSync(directory).isDirectory()) fail(`skill is not a directory: ${directory}`);
  const file = path.join(directory, 'SKILL.md');
  const real = fs.realpathSync(file);
  if (!inside(directory, real)) fail('SKILL.md escapes bundle');
  const body = fs.readFileSync(file, 'utf8');
  const front = skillFrontmatter(body);
  const name = identifier(front.name);
  return { name, path: directory, fingerprint: digest(body) };
}
export function validate(data) {
  object(data, ['version', 'stateRoot', 'sources', 'bindings', 'base', 'profiles', 'targets'], 'manifest');
  if (data.version !== 1) fail('manifest version must be 1');
  absolute(data.stateRoot, 'stateRoot');
  object(data.sources, Object.keys(data.sources ?? {}), 'sources');
  for (const [id, source] of Object.entries(data.sources)) {
    identifier(id); object(source, ['root', 'draftRoot', 'origin', 'owner'], `source ${id}`);
    absolute(source.root, 'source root');
    if (source.draftRoot !== undefined) absolute(source.draftRoot, 'draft root');
    if (!['authored', 'manual', 'managed'].includes(source.origin)) fail('origin must be authored, manual or managed');
    text(source.owner, 'update owner');
  }
  object(data.bindings, Object.keys(data.bindings ?? {}), 'bindings');
  for (const [id, binding] of Object.entries(data.bindings)) {
    identifier(id); object(binding, ['source', 'path'], 'binding');
    if (!data.sources[binding.source]) fail(`unknown source: ${binding.source}`);
    text(binding.path, 'binding path');
    if (path.isAbsolute(binding.path) || binding.path.includes('\\') || binding.path.split('/').some(p => !p || p === '.' || p === '..')) fail('unsafe binding path');
  }
  ids(data.base, 'base');
  object(data.profiles, Object.keys(data.profiles ?? {}), 'profiles');
  for (const [id, profile] of Object.entries(data.profiles)) {
    identifier(id); object(profile, ['purpose', 'cwd', 'add', 'exclude', 'settings'], 'profile');
    text(profile.purpose, 'purpose'); absolute(profile.cwd, 'cwd');
    ids(profile.add, 'add'); ids(profile.exclude, 'exclude');
    if (profile.settings !== undefined) {
      object(profile.settings, ['pi'], 'profile settings (only Pi preferences supported)');
      if (profile.settings.pi !== undefined) {
        const preferences = profile.settings.pi;
        object(preferences, ['defaultProvider', 'defaultModel', 'defaultThinkingLevel', 'quietStartup'], 'Pi preferences');
        for (const key of ['defaultProvider', 'defaultModel']) if (preferences[key] !== undefined) text(preferences[key], `Pi ${key}`);
        if (preferences.defaultThinkingLevel !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(preferences.defaultThinkingLevel)) fail('Pi defaultThinkingLevel: unsupported level');
        if (preferences.quietStartup !== undefined && typeof preferences.quietStartup !== 'boolean' && preferences.quietStartup !== 'header') fail('Pi quietStartup: expected boolean or header');
      }
    }
  }
  object(data.targets, ['pi', 'claude', 'codex', 'antigravity', 'hermes', 'omp'], 'targets');
  for (const [id, target] of Object.entries(data.targets)) {
    object(target, ['executable', 'prefixArgs', 'env'], `target ${id}`);
    text(target.executable, 'executable');
    if (target.prefixArgs !== undefined && (!Array.isArray(target.prefixArgs) || target.prefixArgs.some(v => typeof v !== 'string' || v.includes('\0')))) fail('prefixArgs must be literal strings');
    if (!Array.isArray(target.env) || target.env.some(v => typeof v !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(v))) fail('env must list environment names, not values');
    if (target.prefixArgs?.length && (target.prefixArgs.length !== 1 || !path.isAbsolute(target.prefixArgs[0]) || !/\.(?:c|m)?js$/i.test(target.prefixArgs[0]))) fail('prefixArgs supports one absolute native JS entrypoint only, not discovery/root flags');
    if (target.env.some(v => /^(HOME|USERPROFILE|PI_.*|CLAUDE_CONFIG_DIR|CODEX_HOME|NODE_OPTIONS|NODE_PATH)$/i.test(v))) fail('reserved environment name');
  }
  return data;
}
export function loadManifest(file) {
  const full = path.resolve(file);
  const raw = fs.readFileSync(full, 'utf8');
  let data; try { data = JSON.parse(raw); } catch { fail('manifest must be valid JSON (contents not logged)'); }
  return { file: full, data: validate(data), fingerprint: digest(raw) };
}
export function inventory(manifest) {
  const { data } = manifest;
  const candidates = [];
  const roots = Object.values(data.sources).map(s => fs.realpathSync(s.root));
  const drafts = Object.values(data.sources).filter(s => s.draftRoot).map(s => fs.realpathSync(s.draftRoot));
  if (roots.some(root => drafts.some(draft => inside(root, draft) || inside(draft, root)))) fail('approved and draft roots must be disjoint across all sources');
  if (roots.some((root, i) => roots.some((other, j) => i !== j && (inside(root, other) || inside(other, root))))) fail('canonical approved source roots overlap; declare one update owner');
  for (const [source, spec] of Object.entries(data.sources).sort()) {
    const root = fs.realpathSync(spec.root);
    if (!fs.statSync(root).isDirectory()) fail('source root must be directory');
    if (spec.draftRoot && inside(root, fs.realpathSync(spec.draftRoot))) fail('draft root must be outside approved root');
    for (const entry of fs.readdirSync(root).sort()) {
      if (entry.startsWith('.')) continue;
      const dir = resource(root, entry);
      if (!fs.statSync(dir).isDirectory()) continue;
      if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
      candidates.push({ ...readSkill(dir), source, relative: entry, origin: spec.origin, owner: spec.owner });
    }
  }
  return candidates;
}
export function resolve(manifest, profileId) {
  const profile = manifest.data.profiles[profileId];
  if (!profile) fail(`unknown profile: ${profileId}`);
  const all = inventory(manifest);
  const ids = [...new Set([...manifest.data.base, ...profile.add])].filter(id => !profile.exclude.includes(id)).sort();
  const selected = ids.map(id => {
    const binding = manifest.data.bindings[id];
    let candidate;
    if (binding) {
      const source = manifest.data.sources[binding.source];
      const dir = resource(source.root, binding.path);
      if (source.draftRoot && inside(fs.realpathSync(source.draftRoot), dir)) fail('draft cannot be granted');
      candidate = { ...readSkill(dir), source: binding.source, origin: source.origin, owner: source.owner };
    } else {
      const matches = all.filter(skill => skill.name === id);
      if (matches.length !== 1) fail(`${matches.length ? 'ambiguous' : 'missing'} skill: ${id}; add explicit binding`);
      candidate = matches[0];
    }
    return { id, ...candidate };
  });
  if (new Set(selected.map(s => s.name)).size !== selected.length || new Set(selected.map(s => s.path)).size !== selected.length) fail('native skill name/path collision');
  return { profile: profileId, cwd: profile.cwd, selected };
}
export function initialize(file, stateRoot, cwd) {
  const data = { version: 1, stateRoot: absolute(stateRoot, 'stateRoot'), sources: {}, bindings: {}, base: [], profiles: { default: { purpose: 'Explicit curated profile', cwd: absolute(cwd, 'cwd'), add: [], exclude: [] } }, targets: { pi: { executable: 'pi', env: [] } } };
  validate(data);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return data;
}
