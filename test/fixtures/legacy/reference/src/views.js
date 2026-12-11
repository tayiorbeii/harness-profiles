import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { loadManifest, digest, fail, inside } from './manifest.js';
import { plan } from './plan.js';

export const lstat = file => { try { return fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
export function safeDirectory(directory) {
  const full = path.resolve(directory); const parent = path.dirname(full);
  if (parent !== full) safeDirectory(parent);
  const stat = lstat(full);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) fail(`unsafe directory/symlink parent: ${full}`);
  if (!stat) fs.mkdirSync(full, { mode: 0o700 });
}
function readJSON(file) {
  if (!lstat(file)?.isFile() || lstat(file).isSymbolicLink()) fail(`unsafe metadata: ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeNew(file, data) { fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 }); }
function atomicJSON(file, data) {
  const temp = `${file}.next`;
  // A previous crash may leave this exact owned staging file. Do not overwrite it.
  writeNew(temp, data); fs.renameSync(temp, file);
}
export function viewLocation(p) { return path.dirname(p.privateRoot); }
export function withLock(p, fn) {
  const root = viewLocation(p); safeDirectory(root);
  const lock = path.join(root, '.lock'); const token = randomUUID();
  try { writeNew(lock, { pid: process.pid, host: os.hostname(), token }); }
  catch (e) { if (e.code === 'EEXIST') fail('view locked; use recover only after the owning process exits'); throw e; }
  const release = () => { if (lstat(lock) && readJSON(lock).token === token) fs.unlinkSync(lock); };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') return result.finally(release);
    release(); return result;
  } catch (error) { release(); throw error; }
}
function entryMatches(file, entry) {
  const stat = lstat(file);
  if (!stat) return false;
  if (entry.kind === 'link') {
    const actual = stat.isSymbolicLink() ? path.resolve(path.dirname(file), fs.readlinkSync(file)) : null;
    const normalize = value => process.platform === 'win32' ? path.toNamespacedPath(value) : value;
    return actual !== null && normalize(actual) === normalize(entry.target);
  }
  return stat.isFile() && !stat.isSymbolicLink() && digest(fs.readFileSync(file, 'utf8')) === entry.hash;
}
function verifyEntries(root, entries, missing = false) {
  for (const [relative, entry] of Object.entries(entries)) {
    if (!inside(root, path.resolve(root, relative)) || relative.split(/[\\/]/).includes('..')) fail('unsafe ownership receipt');
    const file = path.join(root, relative);
    if (missing && !lstat(file)) continue;
    if (!entryMatches(file, entry)) fail(`owned entry drift: ${relative}`);
  }
}
function verifyGeneration(root, generation, missing = false) {
  const dir = path.join(root, 'generations', generation.id);
  if (!lstat(dir) && missing) return;
  if (!lstat(dir)?.isDirectory() || lstat(dir).isSymbolicLink()) fail('generation is not owned directory');
  const skillsDir = lstat(path.join(dir, 'skills'));
  if (skillsDir && (skillsDir.isSymbolicLink() || !skillsDir.isDirectory())) fail('skills directory drift');
  verifyEntries(dir, generation.entries, missing);
  const allowed = new Set([...Object.keys(generation.entries), 'skills']);
  for (const entry of fs.readdirSync(dir)) if (!allowed.has(entry)) fail(`unowned generation entry: ${entry}`);
  if (lstat(path.join(dir, 'skills'))) {
    if (lstat(path.join(dir, 'skills')).isSymbolicLink() || !lstat(path.join(dir, 'skills')).isDirectory()) fail('skills directory drift');
    for (const name of fs.readdirSync(path.join(dir, 'skills'))) if (!allowed.has(`skills/${name}`)) fail(`unowned skill entry: ${name}`);
  }
}
function removeGeneration(root, generation, partial = false) {
  verifyGeneration(root, generation, partial);
  const dir = path.join(root, 'generations', generation.id);
  if (!lstat(dir)) return;
  for (const relative of Object.keys(generation.entries)) if (lstat(path.join(dir, relative))) fs.unlinkSync(path.join(dir, relative));
  if (lstat(path.join(dir, 'skills'))) fs.rmdirSync(path.join(dir, 'skills'));
  fs.rmdirSync(dir);
}
function owner(p) { return { version: 1, manifest: p.manifest, profile: p.profile, agent: p.agent }; }
function state(p) {
  const root = viewLocation(p); const marker = path.join(root, 'owner.json');
  if (!lstat(marker)) {
    const entries = fs.readdirSync(root).filter(e => e !== '.lock');
    if (entries.length) fail('unowned target directory; choose an empty state root');
    writeNew(marker, owner(p));
  }
  if (JSON.stringify(readJSON(marker)) !== JSON.stringify(owner(p))) fail('target owned by another manifest/profile/agent');
  const receipt = path.join(root, 'receipt.json');
  return lstat(receipt) ? readJSON(receipt) : { current: null, previous: null, generations: [], nativeEntries: {} };
}
function preflight(p, receipt, missing = false) {
  const root = viewLocation(p);
  // Check parents again under the writer lock. Hostile external filesystem races are outside this boundary.
  safeDirectory(p.privateRoot); safeDirectory(path.join(root, 'generations'));
  verifyEntries(p.privateRoot, receipt.nativeEntries, missing);
  for (const generation of receipt.generations) verifyGeneration(root, generation, missing);
}
function fresh(p) {
  const now = plan(loadManifest(p.manifest), p.profile, p.agent, p.mode);
  if (now.id !== p.id) fail('stale plan; regenerate after manifest/source/path changes');
}
function settingsFor(p) { return `${JSON.stringify(p.settings, null, 2)}\n`; }
export function apply(p) {
  if (!p.capability.launch || p.mode === 'describe') fail('descriptor cannot be applied/launched');
  fresh(p);
  return withLock(p, () => {
    fresh(p); const root = viewLocation(p); const receipt = state(p);
    if (lstat(path.join(root, 'journal.json')) || lstat(path.join(root, 'receipt.json.next'))) fail('interrupted transaction; run recover');
    preflight(p, receipt);
    if (receipt.current === p.id) return { planId: p.id, generation: path.join(root, 'generations', p.id), unchanged: true };
    const nativeFile = path.join(p.privateRoot, 'settings.json');
    const settings = settingsFor(p);
    if (!receipt.nativeEntries['settings.json'] && lstat(nativeFile)) fail('unowned native settings.json');
    if (receipt.nativeEntries['settings.json'] && receipt.nativeEntries['settings.json'].hash !== digest(settings)) fail('native settings contract changed; remove view explicitly first');
    const generation = { id: p.id, selected: p.selected, entries: { 'settings.json': { kind: 'file', hash: digest(settings) } } };
    for (const skill of p.selected) generation.entries[`skills/${skill.id}`] = { kind: 'link', target: skill.path };
    if (receipt.generations.some(g => g.id === p.id)) {
      const next = { ...receipt, previous: receipt.current, current: p.id };
      writeNew(path.join(root, 'journal.json'), { kind: 'pointer', next });
      atomicJSON(path.join(root, 'receipt.json'), next);
      fs.unlinkSync(path.join(root, 'journal.json'));
      return { planId: p.id, generation: path.join(root, 'generations', p.id), unchanged: false };
    }
    const dir = path.join(root, 'generations', p.id);
    if (lstat(dir)) fail('unowned generation collision; not claiming it in a recovery journal');
    const journal = { generation, nativeCreated: !receipt.nativeEntries['settings.json'], nativeHash: digest(settings), receipt };
    writeNew(path.join(root, 'journal.json'), journal);
    fs.mkdirSync(dir); fs.mkdirSync(path.join(dir, 'skills'));
    fs.writeFileSync(path.join(dir, 'settings.json'), settings, { flag: 'wx', mode: 0o600 });
    for (const skill of p.selected) {
      try { fs.symlinkSync(skill.path, path.join(dir, 'skills', skill.id), process.platform === 'win32' ? 'junction' : 'dir'); }
      catch (error) { fail(`native link capability required; no copy fallback (${error.code}) — run recover`); }
    }
    if (journal.nativeCreated) fs.writeFileSync(nativeFile, settings, { flag: 'wx', mode: 0o600 });
    const next = { current: p.id, previous: receipt.current, generations: [...receipt.generations, generation], nativeEntries: { 'settings.json': { kind: 'file', hash: digest(settings) } } };
    atomicJSON(path.join(root, 'receipt.json'), next);
    fs.unlinkSync(path.join(root, 'journal.json'));
    return { planId: p.id, generation: dir, unchanged: false };
  });
}
function withRecoveryLock(p, fn) {
  const root = viewLocation(p); safeDirectory(root); const lock = path.join(root, '.lock');
  if (!lstat(lock)) return withLock(p, fn);
  const observed = readJSON(lock);
  const gate = path.join(root, '.lock.takeover'); const token = randomUUID();
  try { writeNew(gate, { pid: process.pid, host: os.hostname(), token }); }
  catch (error) { if (error.code === 'EEXIST') fail('recovery takeover gate held; an interrupted gate requires operator inspection with all writers stopped'); throw error; }
  let held = true;
  const release = () => {
    if (held) { held = false; if (readJSON(gate).token === token) fs.unlinkSync(gate); }
  };
  try {
    // All hprof stale takeovers serialize here. Never unlink a record read before
    // the gate unless it is still exactly the same dead-owner record.
    if (!lstat(lock) || JSON.stringify(readJSON(lock)) !== JSON.stringify(observed)) fail('lock changed during recovery; retry from current state');
    if (observed.host !== os.hostname() || !Number.isSafeInteger(observed.pid) || observed.pid < 1) fail('lock owner unknown; do not remove');
    try { process.kill(observed.pid, 0); fail('lock owner still alive'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    fs.unlinkSync(lock);
    // Acquire primary before dropping the takeover gate. Ordinary writers can
    // win this create; in that case fail closed without deleting their lock.
    return withLock(p, () => { release(); return fn(); });
  } finally { release(); }
}
export function recover(p) {
  const root = viewLocation(p);
  return withRecoveryLock(p, () => {
    const receipt = state(p);
    safeDirectory(p.privateRoot); safeDirectory(path.join(root, 'generations'));
    const file = path.join(root, 'journal.json');
    if (!lstat(file)) {
      if (lstat(path.join(root, 'receipt.json.next'))) fail('unrecognized receipt staging file; preserve for manual inspection');
      preflight(p, receipt); return { recovered: false };
    }
    const journal = readJSON(file);
    if (journal.kind === 'pointer') {
      preflight(p, receipt);
      const staged = path.join(root, 'receipt.json.next');
      if (lstat(staged)) {
        if (JSON.stringify(readJSON(staged)) !== JSON.stringify(journal.next)) fail('staged receipt drift');
        fs.unlinkSync(staged);
      }
      fs.unlinkSync(file); return { recovered: true, committed: JSON.stringify(receipt) === JSON.stringify(journal.next) };
    }
    if (journal.kind === 'remove') {
      const next = finishRemove(p, journal.receipt);
      const staged = path.join(root, 'receipt.json.next');
      if (lstat(staged)) {
        if (JSON.stringify(readJSON(staged)) !== JSON.stringify(next)) fail('staged receipt drift');
        fs.unlinkSync(staged);
      }
      atomicJSON(path.join(root, 'receipt.json'), next);
      fs.unlinkSync(file); return { recovered: true, committed: true };
    }
    const committed = receipt.current === journal.generation.id;
    verifyGeneration(root, journal.generation, !committed);
    if (!committed) {
      removeGeneration(root, journal.generation, true);
      if (journal.nativeCreated && lstat(path.join(p.privateRoot, 'settings.json'))) {
        verifyEntries(p.privateRoot, { 'settings.json': { kind: 'file', hash: journal.nativeHash } });
        fs.unlinkSync(path.join(p.privateRoot, 'settings.json'));
      }
    }
    const staged = path.join(root, 'receipt.json.next');
    if (lstat(staged)) {
      const expected = { current: journal.generation.id, previous: journal.receipt.current, generations: [...journal.receipt.generations, journal.generation], nativeEntries: { 'settings.json': { kind: 'file', hash: journal.nativeHash } } };
      if (JSON.stringify(readJSON(staged)) !== JSON.stringify(expected)) fail('staged receipt drift');
      fs.unlinkSync(staged);
    }
    fs.unlinkSync(file); return { recovered: true, committed };
  });
}
function finishRemove(p, receipt) {
  const root = viewLocation(p);
  safeDirectory(p.privateRoot); safeDirectory(path.join(root, 'generations'));
  for (const generation of receipt.generations) verifyGeneration(root, generation, true);
  verifyEntries(p.privateRoot, receipt.nativeEntries, true);
  for (const generation of receipt.generations) removeGeneration(root, generation, true);
  for (const relative of Object.keys(receipt.nativeEntries)) if (lstat(path.join(p.privateRoot, relative))) fs.unlinkSync(path.join(p.privateRoot, relative));
  return { current: null, previous: null, generations: [], nativeEntries: {} };
}
export function remove(p) {
  return withLock(p, () => {
    const root = viewLocation(p); const receipt = state(p);
    if (lstat(path.join(root, 'journal.json')) || lstat(path.join(root, 'receipt.json.next'))) fail('run recover before remove');
    preflight(p, receipt, true);
    // Journal before deletion so a killed removal can resume; never recursively remove unknown entries.
    writeNew(path.join(root, 'journal.json'), { kind: 'remove', receipt });
    const next = finishRemove(p, receipt);
    atomicJSON(path.join(root, 'receipt.json'), next);
    fs.unlinkSync(path.join(root, 'journal.json'));
    return { removed: true, nativeState: 'preserved' };
  });
}
export function rollback(p) {
  return withLock(p, () => {
    const root = viewLocation(p); const receipt = state(p);
    if (lstat(path.join(root, 'journal.json')) || lstat(path.join(root, 'receipt.json.next'))) fail('run recover before rollback');
    preflight(p, receipt);
    if (!receipt.previous) fail('no previous owned selection');
    const next = { ...receipt, current: receipt.previous, previous: receipt.current };
    writeNew(path.join(root, 'journal.json'), { kind: 'pointer', next });
    atomicJSON(path.join(root, 'receipt.json'), next);
    fs.unlinkSync(path.join(root, 'journal.json'));
    return { current: next.current, restored: 'owned reference selection only; source bytes/native auth/session state not restored' };
  });
}
