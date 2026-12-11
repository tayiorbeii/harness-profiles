import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { absolute, resource, readSkill, resolve, inventory, loadManifest, fail, digest } from './manifest.js';
import { plan, canonicalPath } from './plan.js';
import { launch } from './launch.js';
import { safeDirectory, lstat, remove, viewLocation } from './views.js';

export function inspectPi(manifest, supplied) {
  const root = absolute(supplied, 'explicit Pi profile path');
  if (!lstat(root)?.isDirectory() || lstat(root).isSymbolicLink()) fail('supply an explicit real Pi profile directory, not a symlink');
  const skills = path.join(root, 'skills'); const known = inventory(manifest);
  const metadata = { profile: root, dryRun: true, settings: lstat(path.join(root, 'settings.json')) ? 'present; contents intentionally not read' : 'absent', forbidden: 'auth/session/token/credential files never opened or enumerated', skills: [] };
  const stat = lstat(skills);
  if (!stat) return metadata;
  if (stat.isSymbolicLink()) return { ...metadata, wholeDirectoryLink: { originalTarget: fs.readlinkSync(skills), originalContext: root, action: 'preserve; no traversal or migration' } };
  if (!stat.isDirectory()) fail('Pi skills entry is not a directory');
  for (const name of fs.readdirSync(skills).sort()) {
    const file = path.join(skills, name); const entry = lstat(file);
    const originalTarget = entry.isSymbolicLink() ? fs.readlinkSync(file) : null;
    let observed = null;
    try { observed = fs.realpathSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const matching = known.filter(s => s.path === observed);
    metadata.skills.push({ name, kind: entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'real-directory' : 'other', originalTarget, originalContext: skills, observedPath: observed, candidates: matching.map(s => ({ source: s.source, name: s.name, owner: s.owner })), conflict: !observed ? 'broken target' : !matching.length ? 'not a known approved canonical reference; no automatic adoption' : known.some(s => s.name === name && s.path !== observed) ? 'same name has other canonical candidates; explicit binding required' : null, action: 'describe only; existing entry remains unowned' });
  }
  return metadata;
}
export function editGuidance(manifest, profile) {
  return { skills: resolve(manifest, profile).selected.map(({ id, path, origin, owner }) => ({ id, path, origin, updateOwner: owner })), baseline: 'unknown; no installer/upstream/revision check performed', choices: [
    'Replacement: explicitly bind the same stable ID to an existing user-maintained approved canonical bundle; record the ownership decision in your source repository. Do not edit installer-owned bytes or ledgers through hprof.',
    'Variant: author a separately named skill in your existing Git-backed draft source, trial it, then approve it and grant that ID explicitly. Avoid native-name collisions.',
    'Only the existing acquisition owner updates its managed bundle/lock. hprof installs, updates, transfers and promotes nothing.',
    'Selection rollback restores generated references/configuration only, not source bytes, installer updates, auth or sessions.'
  ] };
}
export async function trial(manifest, profile, sourceId, relative, forwarded = [], options = {}) {
  plan(manifest, profile, 'pi', 'strict'); // Validate disjoint roots before any temporary write.
  const source = manifest.data.sources[sourceId];
  if (!source?.draftRoot) fail('trial requires an explicitly declared draftRoot');
  const draft = readSkill(resource(source.draftRoot, relative));
  const selection = resolve(manifest, profile);
  if (selection.selected.some(s => s.name === draft.name)) fail('trial native skill name collides with granted skill; use an explicitly named variant');
  const token = `trial-${randomUUID()}`; const root = path.join(canonicalPath(manifest.data.stateRoot), 'trials', token);
  safeDirectory(root);
  const data = structuredClone(manifest.data);
  data.stateRoot = path.join(root, 'state'); data.base = [];
  // This disposable manifest deliberately admits one draft reference for this session,
  // never edits the original approval boundaries and grants no other discovered draft.
  for (const declared of Object.values(data.sources)) delete declared.draftRoot;
  data.sources[token] = { root: source.draftRoot, origin: 'authored', owner: source.owner };
  const draftId = token;
  data.bindings[draftId] = { source: token, path: relative };
  for (const skill of selection.selected) data.bindings[skill.id] = { source: skill.source, path: path.relative(fs.realpathSync(data.sources[skill.source].root), skill.path).split(path.sep).join('/') };
  data.profiles = { [profile]: { ...data.profiles[profile], add: [...selection.selected.map(s => s.id), draftId], exclude: [] } };
  const file = path.join(root, 'manifest.json'); const body = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
  const p = plan(loadManifest(file), profile, 'pi', 'strict');
  let status; let cleanup = 'owned resources removed';
  try { status = await launch(p, ['--no-session', ...forwarded], options); }
  finally {
    // Remove only receipt-owned references/config; never recursively erase native/user state.
    remove(p);
    const view = viewLocation(p);
    for (const entry of ['receipt.json', 'owner.json']) fs.unlinkSync(path.join(view, entry));
    for (const dir of [p.privateRoot, path.join(view, 'generations'), view, path.dirname(view), path.dirname(path.dirname(view)), path.join(root, 'state')]) {
      try { fs.rmdirSync(dir); } catch (e) { if (!['ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e; cleanup = `native/unowned state preserved at ${root}`; }
    }
    if (digest(fs.readFileSync(file, 'utf8')) !== digest(body)) fail('trial manifest drift; preserved for inspection');
    fs.unlinkSync(file);
    try { fs.rmdirSync(root); } catch (e) { if (e.code !== 'ENOTEMPTY') throw e; cleanup = `native/unowned state preserved at ${root}`; }
  }
  return { ...status, cleanup };
}
