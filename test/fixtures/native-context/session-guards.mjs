// Test driver: exercises the GENERATED guarded composition library (hprof-pi-session.mjs) against the
// real public Pi SDK with synthetic files only. No provider, auth, network or model turn.
// argv: <pi package root> <generated library> <scratch root>
// Prints one JSON object of observations; the bun test asserts on it.
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [pkg, library, root] = process.argv.slice(2);
const pi = await import(pathToFileURL(join(pkg, "dist/index.js")).href);
const lib = await import(pathToFileURL(library).href);

const cwd = join(root, "caller");
const owned = join(root, "owned");
const foreignDir = join(root, "foreign");
const agentDir = join(root, "agent");
for (const dir of [cwd, owned, foreignDir, agentDir]) mkdirSync(dir, { recursive: true });
writeFileSync(join(root, "auth.json"), "{}");
writeFileSync(join(root, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }] } } }));
const curated = join(root, "curated");
mkdirSync(curated);
writeFileSync(join(curated, "SKILL.md"), "---\nname: curated\ndescription: curated synthetic skill\n---\nCURATED\n");
// Ambient sentinels that must never load.
mkdirSync(join(cwd, ".pi/extensions"), { recursive: true });
writeFileSync(join(cwd, ".pi/extensions/ambient.js"), "throw new Error('AMBIENT_EXTENSION_LOADED');\n");
mkdirSync(join(cwd, ".pi/skills/ambient"), { recursive: true });
writeFileSync(join(cwd, ".pi/skills/ambient/SKILL.md"), "---\nname: ambient\ndescription: must not load\n---\n");

const foreignManager = pi.SessionManager.create(cwd, foreignDir);
const foreign = foreignManager.getSessionFile();
writeFileSync(foreign, JSON.stringify(foreignManager.getHeader()) + "\n");
const foreignBytes = readFileSync(foreign, "utf8");
const escape = join(owned, "escape.jsonl");
symlinkSync(foreign, escape);

const code = (error) => (error && error.code) || (error && error.message) || String(error);
const inside = (dir, file) => { const rel = relative(realpathSync(dir), file); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel); };
/** Stand-in for the ownership slice's lease policy: regular files (no links) inside the owned store. */
const ownedPolicy = {
  name: "test-owned-store",
  checkSessionFile(file, operation) {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry || !entry.isFile()) throw Object.assign(new Error(lib.SESSION_REFUSED + ": " + operation + " refused: not an owned regular file"), { code: lib.SESSION_REFUSED });
    const real = realpathSync(file);
    if (!inside(owned, real)) throw Object.assign(new Error(lib.SESSION_REFUSED + ": " + operation + " refused: outside the owned store"), { code: lib.SESSION_REFUSED });
    return real;
  },
  checkSessionDir(dir) {
    if (realpathSync(dir) !== realpathSync(owned)) throw Object.assign(new Error(lib.SESSION_REFUSED + ": foreign session dir"), { code: lib.SESSION_REFUSED });
    return realpathSync(dir);
  },
};
/** Deliberately broken variant: the same production composition with a policy that checks nothing. */
const permissivePolicy = { name: "broken-permissive", checkSessionFile: (file) => file, checkSessionDir: (dir) => dir };

const modelRuntime = await pi.ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: join(root, "models.json"), modelsStorePath: join(agentDir, "models-store.json") });
const reports = [];
let factoryRuns = 0;
const counter = () => { factoryRuns++; };
const compose = (policy, startup) => lib.composeGuardedRuntime(pi, {
  cwd, agentDir, modelRuntime,
  settings: { defaultProvider: "fakeprov", defaultModel: "fake-model", packages: [], extensions: [], skills: [] },
  skillPaths: [curated], extensionPaths: [], extensionFactories: [counter], noTools: "all", startup,
  report: (error) => reports.push(code(error)),
  selectModel: async (services, diagnostics) => {
    const selected = await lib.selectPiModel(pi, {}, modelRuntime, services.settingsManager, {}, diagnostics);
    if (selected.refusal) throw new Error(selected.refusal);
    return selected;
  },
}, policy);
/** Bind like stock runRpcMode: every command-context action goes through the (guarded) runtime. */
const bindLikeRpc = async (runtime) => {
  const bind = async () => {
    const session = runtime.session;
    await session.bindExtensions({ mode: "rpc", commandContextActions: {
      waitForIdle: () => session.waitForIdle(),
      newSession: (options) => runtime.newSession(options),
      switchSession: (file, options) => runtime.switchSession(file, options),
      fork: (id, options) => runtime.fork(id, options),
      navigateTree: async () => ({ cancelled: true }),
      reload: () => session.reload(),
    } });
  };
  runtime.setRebindSession(bind);
  await bind();
  return () => runtime.session.extensionRunner.createCommandContext();
};
const persist = (manager) => {
  writeFileSync(manager.getSessionFile(), [manager.getHeader(), ...manager.getEntries()].map((x) => JSON.stringify(x)).join("\n") + "\n");
  return readFileSync(manager.getSessionFile(), "utf8");
};
const out = { startup: {}, control: {}, guarded: {}, memory: {} };

// Startup validation precedes public open/forkFrom/create: an unreadable foreign file is refused by policy, not by EACCES.
chmodSync(foreign, 0o000);
for (const [name, startup] of Object.entries({
  open: { kind: "file", file: foreign, dir: owned },
  fork: { kind: "fork", source: foreign, dir: owned },
  escape: { kind: "file", file: escape, dir: owned },
  freshForeignDir: { kind: "fresh", dir: foreignDir },
})) {
  try { lib.openInitialSession(pi, startup, ownedPolicy, cwd); out.startup[name] = "opened"; } catch (error) { out.startup[name] = code(error); }
}
chmodSync(foreign, 0o644);

// Broken-first control: with the permissive policy the production composition activates the foreign transcript.
{
  const runtime = (await compose(permissivePolicy, { kind: "fresh", dir: owned })).runtime;
  const ctx = await bindLikeRpc(runtime);
  await ctx().newSession({ setup: async (sm) => sm.setSessionFile(foreign) });
  out.control.activeIsForeign = runtime.session.sessionManager.getSessionFile() === realpathSync(foreign) || runtime.session.sessionManager.getSessionFile() === foreign;
  await runtime.dispose();
}

// Guarded composition with an owned-store policy.
{
  const { runtime } = await compose(ownedPolicy, { kind: "fresh", dir: owned });
  const ctx = await bindLikeRpc(runtime);
  const g = out.guarded;
  g.runtimeIsAgentSessionRuntime = runtime instanceof pi.AgentSessionRuntime;
  g.managerIsSessionManager = runtime.session.sessionManager instanceof pi.SessionManager;
  g.managerIdentityStable = runtime.session.sessionManager === runtime.session.sessionManager;
  const first = runtime.session.sessionManager;
  first.appendSessionInfo("first owned");
  const firstFile = first.getSessionFile();
  const firstBytes = persist(first);

  // Explicit switches: foreign, symlink escape -> cancelled, prior session retained.
  g.switchForeign = await ctx().switchSession(foreign);
  g.switchEscape = await ctx().switchSession(escape);
  g.afterDeniedSwitch = runtime.session.sessionManager.getSessionFile() === firstFile;
  // The mandatory gate itself cancels (a path that reached Pi's own before-switch event).
  g.gateCancel = await runtime.session.extensionRunner.emit({ type: "session_before_switch", reason: "resume", targetSessionFile: foreign });

  // Denied setup after a legitimate newSession: error reported after rebinding; NEW owned session current; no withSession.
  let deniedWithSession = false;
  try {
    await ctx().newSession({ setup: async (sm) => sm.setSessionFile(foreign), withSession: async () => { deniedWithSession = true; } });
    g.deniedSetup = "resolved";
  } catch (error) { g.deniedSetup = code(error); }
  const afterDenied = runtime.session.sessionManager.getSessionFile();
  g.afterDeniedSetup = { isNew: afterDenied !== firstFile, owned: inside(owned, afterDenied), withSessionRan: deniedWithSession, firstIntact: readFileSync(firstFile, "utf8") === firstBytes };
  g.reboundAfterDenied = runtime.session.extensionRunner.hasHandlers("session_before_switch");
  g.newManagerIsSessionManager = runtime.session.sessionManager instanceof pi.SessionManager;

  // Legitimate setup + withSession on the replacement.
  let withSessionCwd = null;
  await ctx().newSession({ setup: async (sm) => { sm.appendSessionInfo("owned setup"); }, withSession: async (replaced) => { withSessionCwd = replaced.cwd; } });
  g.legitSetup = { name: runtime.session.sessionManager.getSessionName(), withSessionCwd, owned: inside(owned, runtime.session.sessionManager.getSessionFile()) };

  // Reload: no factory rerun of the runtime factory, managed inputs and gate retained.
  const runsBefore = factoryRuns;
  await ctx().reload();
  g.reload = {
    extensionFactoriesReapplied: factoryRuns > runsBefore,
    gate: runtime.session.extensionRunner.hasHandlers("session_before_switch") && runtime.session.extensionRunner.hasHandlers("session_before_fork"),
    defaultModel: runtime.services.settingsManager.getDefaultModel(),
    skills: runtime.services.resourceLoader.getSkills().skills.map((s) => s.name),
    activeTools: runtime.session.getActiveToolNames(),
    switchForeignAfterReload: await ctx().switchSession(foreign),
  };

  // Fork of an owned persisted session preserves source bytes; legitimate resume rebinds.
  const source = runtime.session.sessionManager;
  const sourceFile = source.getSessionFile();
  const sourceBytes = persist(source);
  const forked = await ctx().fork(source.getEntries().at(-1).id, { position: "at" });
  const forkFile = runtime.session.sessionManager.getSessionFile();
  g.fork = { cancelled: forked.cancelled, distinct: forkFile !== sourceFile, owned: inside(owned, forkFile), sourceIntact: readFileSync(sourceFile, "utf8") === sourceBytes };
  const resumed = await ctx().switchSession(sourceFile);
  g.resume = { cancelled: resumed.cancelled, current: runtime.session.sessionManager.getSessionFile() === realpathSync(sourceFile), managerIsSessionManager: runtime.session.sessionManager instanceof pi.SessionManager };
  // Direct public manager change on the guarded manager is validated too.
  try { runtime.session.sessionManager.setSessionFile(foreign); g.directSet = "accepted"; } catch (error) { g.directSet = code(error); }
  g.managerAfterDirectSet = runtime.session.sessionManager.getSessionFile() === realpathSync(sourceFile);
  try { await runtime.importFromJsonl(foreign); g.import = "imported"; } catch (error) { g.import = code(error); }
  // A replacement runtime still gets the same managed inputs.
  await ctx().newSession();
  g.afterReplacement = { defaultModel: runtime.services.settingsManager.getDefaultModel(), skills: runtime.services.resourceLoader.getSkills().skills.map((s) => s.name), activeTools: runtime.session.getActiveToolNames() };
  await runtime.dispose();
}

// The shipped default policy: in-memory only, every file operation refused, in-memory branching allowed.
{
  const { runtime } = await lib.composeGuardedRuntime(pi, {
    cwd, agentDir, modelRuntime, settings: {}, skillPaths: [curated], extensionPaths: [], extensionFactories: [], noTools: "all",
    startup: { kind: "memory" }, report: (error) => reports.push(code(error)),
    selectModel: async (services, diagnostics) => lib.selectPiModel(pi, {}, modelRuntime, services.settingsManager, {}, diagnostics),
  }, lib.memoryOnlyPolicy);
  const ctx = await bindLikeRpc(runtime);
  const m = out.memory;
  m.persisted = runtime.session.sessionManager.isPersisted();
  m.switch = await ctx().switchSession(foreign);
  try { await ctx().newSession({ setup: async (sm) => sm.setSessionFile(foreign) }); m.setup = "resolved"; } catch (error) { m.setup = code(error); }
  m.stillMemory = runtime.session.sessionManager.isPersisted() === false && runtime.session.sessionManager.getSessionFile() === undefined;
  for (const [name, startup] of Object.entries({ fresh: { kind: "fresh", dir: owned }, file: { kind: "file", file: join(owned, "x.jsonl"), dir: owned } })) {
    try { lib.openInitialSession(pi, startup, lib.memoryOnlyPolicy, cwd); m[name] = "opened"; } catch (error) { m[name] = code(error); }
  }
  await runtime.dispose();
}

out.foreignIntact = readFileSync(foreign, "utf8") === foreignBytes;
out.reports = reports;
process.stdout.write(JSON.stringify(out) + "\n");
