#!/usr/bin/env node
// Disposable shared-auth lock probe for native context storage.
// Uses the INSTALLED Pi FileAuthStorageBackend against synthetic JSON in a temp dir.
// Never reads real ~/.pi/agent files. Usage:
//   node probes/native-context/auth-lock-probe.mjs [piPackageDir]
import { spawn } from "node:child_process";
import {
  existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_PKG = join(process.env.HOME, ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent");

async function loadBackend(pkg) {
  const mod = await import(pathToFileURL(join(pkg, "dist/core/auth-storage.js")).href);
  return mod.FileAuthStorageBackend;
}

const json = (o) => JSON.stringify(o, null, 2);
const parse = (s) => (s ? JSON.parse(s) : {});
const waitFor = async (p, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (existsSync(p)) return true; await sleep(10); }
  return false;
};

// ---- child mode ------------------------------------------------------------
// child <pkg> <role> <authPath|"default"> <dir>
//  role A: hold lock, signal A-locked, wait (<=HPROF_A_WAIT_MS, default 1500ms) for B-done, then write stale snapshot + a
//  role B: wait for A-locked, then withLockAsync add b, signal B-done.
//  A.sawBDoneWhileLocked === true  <=>  B completed a locked write while A held its lock.
async function child([pkg, role, authArg, dir]) {
  const Backend = await loadBackend(pkg);
  const backend = authArg === "default" ? new Backend() : new Backend(authArg);
  const out = { role, lockTarget: backend.authPath };
  if (role === "A") {
    await backend.withLockAsync(async (cur) => {
      const snap = parse(cur);
      writeFileSync(join(dir, "A-locked"), "1");
      out.sawBDoneWhileLocked = await waitFor(join(dir, "B-done"), Number(process.env.HPROF_A_WAIT_MS ?? 1500));
      return { result: undefined, next: json({ ...snap, a: { type: "api_key", key: "fake-a" } }) };
    });
  } else {
    await waitFor(join(dir, "A-locked"), 5000);
    const t0 = Date.now();
    await backend.withLockAsync(async (cur) => {
      return { result: undefined, next: json({ ...parse(cur), b: { type: "api_key", key: "fake-b" } }) };
    });
    out.waitedMs = Date.now() - t0;
    writeFileSync(join(dir, "B-done"), "1");
  }
  process.stdout.write(JSON.stringify(out));
}

function run(pkg, role, authArg, dir, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [SELF, "child", pkg, role, authArg, dir], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let o = "", e = "";
    p.stdout.on("data", (d) => (o += d));
    p.stderr.on("data", (d) => (e += d));
    p.on("close", (code) => (code === 0 ? resolve(JSON.parse(o)) : reject(new Error(`${role} exit ${code}: ${e}`))));
  });
}

// ---- scenarios -------------------------------------------------------------
function layout(root) {
  const base = join(root, "base"), pa = join(root, "profA"), pb = join(root, "profB");
  for (const d of [base, pa, pb]) mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(join(base, "auth.json"), json({ seed: { type: "api_key", key: "fake-seed" } }), { mode: 0o600 });
  return { base, pa, pb, target: join(base, "auth.json") };
}
const survivors = (target) => Object.keys(parse(readFileSync(target, "utf-8"))).sort();

async function main() {
  const pkg = process.argv[2] ?? DEFAULT_PKG;
  const Backend = await loadBackend(pkg);
  const version = JSON.parse(readFileSync(join(pkg, "package.json"), "utf-8")).version;
  const root = mkdtempSync(join(tmpdir(), "hprof-auth-probe-"));
  const results = {};
  try {
    // S1 route (a) in-process: two per-file symlink aliases
    {
      const L = layout(join(root, "s1"));
      symlinkSync(L.target, join(L.pa, "auth.json"));
      symlinkSync(L.target, join(L.pb, "auth.json"));
      const A = new Backend(join(L.pa, "auth.json")), B = new Backend(join(L.pb, "auth.json"));
      let bEntered = false;
      A.withLock((cur) => {
        B.withLock((c2) => { bEntered = true; return { result: 0, next: json({ ...parse(c2), b: 1 }) }; });
        return { result: 0, next: json({ ...parse(cur), a: 1 }) };
      });
      results.s1_alias_inProcess = { bEnteredWhileALocked: bEntered, survivors: survivors(L.target),
        linksRetained: lstatSync(join(L.pa, "auth.json")).isSymbolicLink() && lstatSync(join(L.pb, "auth.json")).isSymbolicLink(),
        lostUpdate: !survivors(L.target).includes("b") };
    }
    // S2 route (b) in-process: both writers use the canonical base path
    {
      const L = layout(join(root, "s2"));
      const A = new Backend(L.target), B = new Backend(L.target);
      let bErr;
      A.withLock((cur) => {
        try { B.withLock((c2) => ({ result: 0, next: json({ ...parse(c2), b: 1 }) })); } catch (e) { bErr = e.code; }
        return { result: 0, next: json({ ...parse(cur), a: 1 }) };
      });
      B.withLock((c2) => ({ result: 0, next: json({ ...parse(c2), b: 1 }) })); // native caller retry
      results.s2_canonical_inProcess = { bInsideAError: bErr ?? null, survivors: survivors(L.target), lostUpdate: !survivors(L.target).includes("b") };
    }
    // S3 route (a) cross-process: profile alias A vs profile alias B
    {
      const L = layout(join(root, "s3")); const sig = join(root, "s3sig"); mkdirSync(sig);
      symlinkSync(L.target, join(L.pa, "auth.json")); symlinkSync(L.target, join(L.pb, "auth.json"));
      const [a, b] = await Promise.all([
        run(pkg, "A", "default", sig, { PI_CODING_AGENT_DIR: L.pa }),
        run(pkg, "B", "default", sig, { PI_CODING_AGENT_DIR: L.pb })]);
      results.s3_alias_crossProcess = { a, b, survivors: survivors(L.target), lostUpdate: !survivors(L.target).includes("b") };
    }
    // S4 route (a) cross-process: profile alias A vs ORDINARY session on base dir
    {
      const L = layout(join(root, "s4")); const sig = join(root, "s4sig"); mkdirSync(sig);
      symlinkSync(L.target, join(L.pa, "auth.json"));
      const [a, b] = await Promise.all([
        run(pkg, "A", "default", sig, { PI_CODING_AGENT_DIR: L.pa }),
        run(pkg, "B", "default", sig, { PI_CODING_AGENT_DIR: L.base })]);
      results.s4_alias_vs_ordinary_crossProcess = { a, b, survivors: survivors(L.target), lostUpdate: !survivors(L.target).includes("b") };
    }
    // S5 route (b) cross-process: profile launched with PI_CODING_AGENT_DIR=base vs ordinary session
    {
      const L = layout(join(root, "s5")); const sig = join(root, "s5sig"); mkdirSync(sig);
      const [a, b] = await Promise.all([
        run(pkg, "A", "default", sig, { PI_CODING_AGENT_DIR: L.base }),
        run(pkg, "B", "default", sig, { PI_CODING_AGENT_DIR: L.base })]);
      results.s5_canonical_crossProcess = { a, b, survivors: survivors(L.target), lostUpdate: !survivors(L.target).includes("b") };
    }
    // S6 route (c): symlink the lock path too (relies on proper-lockfile internals)
    {
      const L = layout(join(root, "s6"));
      symlinkSync(L.target, join(L.pa, "auth.json"));
      symlinkSync(L.target + ".lock", join(L.pa, "auth.json.lock")); // dangling until base locks
      const A = new Backend(join(L.pa, "auth.json"));
      let unlocked;
      try { A.withLock((c) => ({ result: 0, next: json({ ...parse(c), a: 1 }) })); unlocked = "acquired"; }
      catch (e) { unlocked = e.code ?? String(e); }
      const Base = new Backend(L.target);
      let whileBaseLocked;
      Base.withLock((c) => {
        try { A.withLock((c2) => ({ result: 0, next: c2 })); whileBaseLocked = "acquired"; } catch (e) { whileBaseLocked = e.code ?? String(e); }
        return { result: 0 };
      });
      results.s6_lockSymlink = { aWhenBaseUnlocked: unlocked, aWhileBaseLocked: whileBaseLocked,
        lockLinkStillPresent: (() => { try { return lstatSync(join(L.pa, "auth.json.lock")).isSymbolicLink(); } catch { return false; } })() };
    }
    // S7 lifecycle on route (a) references: native write keeps link+mode, rotation, dangling, cleanup
    {
      const L = layout(join(root, "s7"));
      const link = join(L.pa, "auth.json");
      symlinkSync(L.target, link);
      const A = new Backend(link);
      A.withLock((c) => ({ result: 0, next: json({ ...parse(c), w: 1 }) }));
      const afterWrite = { linkRetained: lstatSync(link).isSymbolicLink(), targetMode: (statSync(L.target).mode & 0o777).toString(8), targetHasWrite: survivors(L.target).includes("w") };
      // rotation: replace target by rename
      writeFileSync(L.target + ".new", json({ rotated: 1 }), { mode: 0o600 });
      renameSync(L.target + ".new", L.target);
      let seen; A.withLock((c) => { seen = Object.keys(parse(c)); return { result: 0 }; });
      const rotation = { aliasSeesRotated: seen.includes("rotated"), linkRetained: lstatSync(link).isSymbolicLink() };
      // dangling: remove target, native withLock via alias
      unlinkSync(L.target);
      A.withLock((c) => ({ result: 0 }));
      const dangling = { nativeRecreatedTargetThroughLink: existsSync(L.target), linkRetained: lstatSync(link).isSymbolicLink(),
        recreatedContent: existsSync(L.target) ? readFileSync(L.target, "utf-8") : null };
      // cleanup: unlink only the owned alias (verified to point at the target first)
      const ownedLink = readlinkSync(link) === L.target;
      if (ownedLink) unlinkSync(link);
      results.s7_lifecycle = { afterWrite, rotation, dangling, ownedLinkVerified: ownedLink, cleanupPreservesTarget: existsSync(L.target) };
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  process.stdout.write(json({
    kind: "native-context Stage A probe; installed FileAuthStorageBackend; synthetic fixtures only",
    nativePi: version, platform: process.platform, node: process.version, backend: join(pkg, "dist/core/auth-storage.js"),
    results,
  }) + "\n");
}

if (process.argv[2] === "child") child(process.argv.slice(3)).catch((e) => { console.error(e); process.exit(1); });
else main().catch((e) => { console.error(e); process.exit(1); });
