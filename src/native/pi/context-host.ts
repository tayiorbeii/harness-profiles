/**
 * Source text of the generated Pi SDK host (`<generation>/hprof-pi-host.mjs`).
 *
 * The host runs Pi's own InteractiveMode / runRpcMode / runPrintMode through the
 * public "." export of the installed `@earendil-works/pi-coding-agent`, with:
 * - a PRIVATE agent dir (PI_CODING_AGENT_DIR = the profile's private root) for
 *   settings, trust, sessions, keybindings, logs and MCP config/auth;
 * - ONE ModelRuntime bound to the BASE `auth.json` / `models.json` and
 *   `models-store.json`: the same lexical paths and lock identities as an
 *   ordinary `pi` on that base dir, so cached dynamic catalogs and favorite
 *   model IDs resolve consistently across profiles.
 *
 * Forwarded arguments: hprof validates them against the one Pi inventory
 * (src/launch/native-args/pi.ts) before spawning. The host repeats only the
 * refusals, as data generated from that inventory (`refusedOptions`,
 * `refusedSubcommands`), and otherwise honours every option Pi 1.4.0 parses
 * with the semantics of Pi's own CLI (dist/main.js, cited inline). Value-level
 * boundaries are structural: `-e` resolves only local paths and the
 * codemode/tool-search builtins, and `--session` resolves only ids inside the
 * private session dir.
 *
 * Pi helpers that the "." export does not expose are deep-imported from
 * `dist/` by file URL. They were verified on Pi 1.4.0; the host runs on any
 * version (hprof reports an untested one at launch), and a moved helper fails
 * the import with Pi's own error.
 *
 * It is embedded as text so the standalone hprof binary can emit it. It must
 * not contain backticks or template placeholders. Evidence:
 * docs/implementation/effect-rewrite/native-context-sdk-host-probe.json,
 * docs/research/arg-passthrough/pi.md.
 */
export const PI_HOST_FILE = "hprof-pi-host.mjs"
export const PI_HOST_CONFIG_FILE = "hprof-pi-host.json"
export const PI_RUNTIME_SETTINGS_DIRECTORY = "pi-runtime"

/**
 * JavaScript text of selectPiModel(pi, request, modelRuntime, settingsManager, origins, diagnostics, situation),
 * shared verbatim by the generated hosts (`hprof-pi-host.mjs` and the T3 session host library).
 * situation: { hasExistingSession, metadataOnly }, both false when omitted (a fresh session).
 */
export const piModelSelectionSource = String.raw`// Shared by the hprof Pi hosts: CLI model flags, scoped models and the E8 requested-default refusal.
// Returns the selection, or a refusal message the caller reports (no fallback model is ever chosen).
async function selectPiModel(pi, request, modelRuntime, settingsManager, origins, diagnostics, situation) {
  const hasExistingSession = situation?.hasExistingSession === true;
  const metadataOnly = situation?.metadataOnly === true;
  let model;
  let thinkingLevel = request.thinking;
  let cliThinkingFromModel = false;
  if (request.provider && !request.model) diagnostics.push({ type: "error", message: "--provider requires --model" });
  if (request.model) {
    const resolved = pi.resolveCliModel({ cliProvider: request.provider, cliModel: request.model, cliThinking: request.thinking, modelRuntime });
    if (resolved.warning) diagnostics.push({ type: "warning", message: resolved.warning });
    if (resolved.error) diagnostics.push({ type: "error", message: resolved.error });
    model = resolved.model;
    if (!thinkingLevel && resolved.model && resolved.thinkingLevel) { thinkingLevel = resolved.thinkingLevel; cliThinkingFromModel = true; }
  }
  let scopedModels;
  const modelPatterns = request.models ?? settingsManager.getEnabledModels();
  if (modelPatterns && modelPatterns.length > 0) {
    const scope = await pi.resolveModelScopeWithDiagnostics(modelPatterns, modelRuntime);
    for (const d of scope.diagnostics ?? []) diagnostics.push(d);
    scopedModels = scope.scopedModels.map((s) => ({ model: s.model, thinkingLevel: s.thinkingLevel }));
    // main.js:390: scoped models pick the model only for a fresh session; the profile's default model
    // wins when it is in scope, so cycling starts from it.
    if (!model && scopedModels.length > 0 && !hasExistingSession) {
      const defaultProvider = settingsManager.getDefaultProvider();
      const defaultModel = settingsManager.getDefaultModel();
      const preferredModel = defaultProvider && defaultModel ? modelRuntime.getModel(defaultProvider, defaultModel) : undefined;
      const selected = preferredModel
        ? scopedModels.find(({ model: candidate }) => candidate.provider === preferredModel.provider && candidate.id === preferredModel.id)
        : undefined;
      const initial = selected ?? scopedModels[0];
      model = initial.model;
      if (!request.thinking && initial.thinkingLevel) thinkingLevel = initial.thinkingLevel;
    }
  }
  // E8: a requested default (private settings: inherited base snapshot or profile settings.pi) must be
  // the model Pi selects. Pi's own default path (findInitialModel) uses it only when both keys are set,
  // the model is in the catalog and its provider has configured credentials, and otherwise silently
  // takes another available model. A CLI --model/--models choice wins; no defaults = automatic selection;
  // with no model available at all, nothing could be substituted and Pi's own no-model state stands.
  // A resumed session restores its own model; --help/--list-models never start a session.
  let refusal;
  if (!model && !hasExistingSession && !metadataOnly) {
    const defaultProvider = settingsManager.getDefaultProvider();
    const defaultModel = settingsManager.getDefaultModel();
    if (defaultProvider !== undefined || defaultModel !== undefined) {
      const show = (key, value) => key + "=" + (value ?? "(unset)") + (origins[key] ? " (" + origins[key] + ")" : "");
      let reason;
      if (!defaultProvider || !defaultModel) reason = "Pi uses a default only when both defaultProvider and defaultModel are set";
      else {
        const found = modelRuntime.getModel(defaultProvider, defaultModel);
        if (!found) reason = "the model is not in this Pi context's catalog (models.json, built-ins, declared provider modules)";
        else if (!modelRuntime.hasConfiguredAuth(found.provider)) reason = "provider " + found.provider + " has no configured credentials";
      }
      // Refuse only when Pi would substitute another model (findInitialModel takes the first available
      // one). With nothing available (e.g. signed out) Pi starts without a model: nothing is substituted.
      if (reason && modelRuntime.getAvailableSnapshot().length > 0) {
        refusal = "requested default model " + show("defaultProvider", defaultProvider) + ", " + show("defaultModel", defaultModel) +
          " cannot be used: " + reason + "; no fallback model was chosen. Fix profile settings.pi or the base settings.json, or pass --model.";
      }
    }
  }
  return { model, thinkingLevel, scopedModels, refusal, cliThinkingFromModel };
}
`

export const piHostSource = String.raw`#!/usr/bin/env node
// Generated by hprof. Do not edit: the next apply replaces this generation.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fail = (code, message) => { process.stderr.write("hprof-pi-host: " + message + "\n"); process.exit(code); };
const config = JSON.parse(readFileSync(join(here, "hprof-pi-host.json"), "utf-8"));
if (config.version !== 1) fail(2, "unsupported host config version");
const local = (p) => (isAbsolute(p) ? p : join(here, p));
const args = process.argv.slice(2);

// Defense in depth: hprof checks forwarded arguments against the Pi inventory before spawning.
// Repeat its refusals here. Pi dispatches subcommands only from argv[0] (main.js:472-491).
const refusedSubcommand = config.refusedSubcommands.find((s) => s.name === args[0]);
if (refusedSubcommand) fail(2, "pi subcommand " + args[0] + " is refused: " + refusedSubcommand.reason);

const agentDir = process.env.PI_CODING_AGENT_DIR;
if (!agentDir || agentDir !== config.privateAgentDir) fail(2, "PI_CODING_AGENT_DIR must be the profile private agent dir");
// Never let native code create base identity files (ensureFileExists would write "{}").
const authPath = join(config.baseAgentDir, "auth.json");
if (!existsSync(authPath)) fail(78, "base auth.json is missing; sign in with ordinary pi first or choose the isolated identity policy");

// main.js:455-459
if (args.includes("--offline") || ["1", "true", "yes"].includes((process.env.PI_OFFLINE ?? "").toLowerCase())) { process.env.PI_OFFLINE = "1"; process.env.PI_SKIP_VERSION_CHECK = "1"; }
process.title = "pi";
process.env.PI_CODING_AGENT = "true";
process.env.AI_AGENT = "pi";

const pi = await import(pathToFileURL(join(config.piPackage, "dist", "index.js")).href);
// Pi internals the "." export lacks (pinned by the supported-version gate above).
const internal = (rel) => import(pathToFileURL(join(config.piPackage, "dist", rel)).href);
const parsed = pi.parseArgs(args);
for (const d of parsed.diagnostics) process.stderr.write((d.type === "error" ? "Error: " : "Warning: ") + d.message + "\n");
if (parsed.diagnostics.some((d) => d.type === "error")) process.exit(1);
// Refused options, checked on what Pi parsed: the built-in field, or the same name left as an
// unknown flag (--api-key=x, or --api-key with no value, args.js:241-255).
for (const option of config.refusedOptions) {
  const used = parsed[option.field] !== undefined || option.names.some((n) => n.startsWith("--") && parsed.unknownFlags.has(n.slice(2)));
  if (used) fail(2, "pi option " + option.names[0] + " is refused: " + option.reason);
}
if (parsed.version) { process.stdout.write(pi.VERSION + "\n"); process.exit(0); }

const cwd = process.cwd();
// Pi's resolvePath (utils/paths.js:62-87): ~ expansion, file:// URLs, then relative to cwd.
const resolvePath = (value, base) => {
  let p = value;
  if (p === "~") p = homedir();
  else if (p.startsWith("~/")) p = join(homedir(), p.slice(2));
  if (/^file:\/\//.test(p)) p = fileURLToPath(p);
  return isAbsolute(p) ? resolve(p) : resolve(base, p);
};
// Pi's isLocalPath (utils/paths.js:35-48) + resolveCliPaths (main.js:441-443).
const isLocalPath = (v) => !/^(npm|git|github|http|https|ssh|builtin):/.test(v.trim());
const resolveCliPaths = (values) => (values ?? []).map((v) => (isLocalPath(v) ? resolvePath(v, cwd) : v));

// --export (main.js:507-520): read a session file, write HTML, exit; no session starts.
if (parsed.export) {
  const { exportFromFile } = await internal("core/export-html/index.js");
  let result;
  try { result = await exportFromFile(parsed.export, parsed.messages.length > 0 ? parsed.messages[0] : undefined); }
  catch (error) { process.stderr.write("Error: " + (error instanceof Error ? error.message : "Failed to export session") + "\n"); process.exit(1); }
  process.stdout.write("Exported to: " + result + "\n");
  process.exit(0);
}

// Mode (main.js:81-92). Piped stdin turns interactive into print (main.js:728-733); the TTY test covers it.
const mode = parsed.mode === "rpc" ? "rpc" : parsed.mode === "json" ? "json" : parsed.print || !process.stdin.isTTY || !process.stdout.isTTY ? "print" : "interactive";
const metadataOnly = parsed.help === true || parsed.listModels !== undefined;
// main.js:526-529
if (parsed.mode === "rpc" && parsed.fileArgs.length > 0) fail(1, "@file arguments are not supported in RPC mode");
// main.js:230-264 (validateForkFlags, validateSessionIdFlags)
const conflicts = (pairs) => pairs.filter(([on]) => on).map(([, name]) => name);
if (parsed.fork) {
  const c = conflicts([[parsed.session, "--session"], [parsed.continue, "--continue"], [parsed.resume, "--resume"], [parsed.noSession, "--no-session"]]);
  if (c.length > 0) fail(1, "--fork cannot be combined with " + c.join(", "));
}
const sessionManagerModule = await internal("core/session-manager.js");
if (parsed.sessionId !== undefined) {
  const c = conflicts([[parsed.session, "--session"], [parsed.continue, "--continue"], [parsed.resume, "--resume"]]);
  if (c.length > 0) fail(1, "--session-id cannot be combined with " + c.join(", "));
  try { sessionManagerModule.assertValidSessionId(parsed.sessionId); } catch (error) { fail(1, error instanceof Error ? error.message : String(error)); }
}
// --session stays inside the private store: an id or id prefix, never a file path.
if (parsed.session && (parsed.session.includes("/") || parsed.session.includes("\\") || parsed.session.endsWith(".jsonl"))) {
  fail(2, "--session accepts a session id from this profile's private session store, not a file path; use --fork <path> to copy a session in");
}

// -e (main.js:441-443 + resource loader): local paths resolve against cwd; codemode/tool-search map to
// Pi's exported factories. Anything else would install or load code hprof does not select: refuse it.
const builtinFactories = { codemode: pi.createCodemodeExtension, "tool-search": pi.createToolSearchExtension };
const cliExtensionPaths = [];
const cliBuiltins = [];
for (const source of parsed.extensions ?? []) {
  if (source.startsWith("builtin:")) {
    const name = source.slice("builtin:".length);
    if (!builtinFactories[name]) fail(2, "-e " + source + " is not available on the hprof Pi host (only builtin:codemode and builtin:tool-search; MCP servers come from the profile's MCP selection)");
    cliBuiltins.push(name);
    continue;
  }
  if ((/^[A-Za-z][A-Za-z0-9+.-]*:/.test(source) && !/^file:/.test(source) && !/^[A-Za-z]:[\\/]/.test(source)) || /^[\w.-]+@[\w.-]+:/.test(source)) {
    fail(2, "-e " + source + " is refused: remote extension sources install code at launch; install it locally and pass -e <path>");
  }
  cliExtensionPaths.push(resolvePath(source, cwd));
}
// --no-mcp drops the profile's generated MCP extension(s) and the builtins they need for this run.
const extensionPaths = [...config.extensions.map(local), ...(parsed.noMcp ? [] : config.mcpExtensions.map(local)), ...cliExtensionPaths];
const builtinNames = [...new Set([...(parsed.noMcp ? [] : config.mcpBuiltins), ...cliBuiltins])];
const extensionFactories = builtinNames.map((name) => {
  if (!builtinFactories[name]) fail(2, "unknown builtin extension: " + name);
  return builtinFactories[name]();
});
const skillPaths = [...config.skills.map(local), ...resolveCliPaths(parsed.skills)];
const promptTemplatePaths = resolveCliPaths(parsed.promptTemplates);
const themePaths = resolveCliPaths(parsed.themes);

// Native UI metadata/preferences are mutable; the generation's settings and owned root file are not.
const runtimeDir = config.runtimeSettingsDir;
if (runtimeDir !== join(agentDir, "pi-runtime")) fail(2, "invalid private runtime settings directory");
const dirInfo = lstatSync(runtimeDir, { throwIfNoEntry: false });
if (dirInfo && !dirInfo.isDirectory()) fail(78, "private runtime settings directory must not be a link");
if (!dirInfo) mkdirSync(runtimeDir, { mode: 0o700 });
const runtimeFile = join(runtimeDir, "settings.json");
const fileInfo = lstatSync(runtimeFile, { throwIfNoEntry: false });
if (fileInfo && !fileInfo.isFile()) fail(78, "private runtime settings must be a regular file");
const currentSettings = fileInfo ? readFileSync(runtimeFile, "utf-8") : undefined;
const savedSettings = currentSettings === undefined ? {} : JSON.parse(currentSettings);
if (!savedSettings || typeof savedSettings !== "object" || Array.isArray(savedSettings)) fail(78, "invalid private runtime settings");
const managedSettings = JSON.parse(readFileSync(join(here, "settings.json"), "utf-8"));
// Reassert the profile's controlled defaults on startup; preserve Pi's other native preferences.
const nextSettings = JSON.stringify({ ...savedSettings, ...managedSettings }, null, 2) + "\n";
if (nextSettings !== currentSettings) {
  const staged = join(runtimeDir, ".hprof-settings-" + randomUUID() + ".next");
  writeFileSync(staged, nextSettings, { flag: "wx", mode: 0o600 });
  renameSync(staged, runtimeFile);
}
const modelRuntime = await pi.ModelRuntime.create({
  authPath,
  modelsPath: join(config.baseAgentDir, "models.json"),
  modelsStorePath: join(config.baseAgentDir, "models-store.json"),
  signal: AbortSignal.timeout(15000),
});

// Trust: --approve / --no-approve (parsed.projectTrustOverride, last wins) for this run, else the PRIVATE
// trust store only; the SDK default would trust every project. Discovery flags stay off regardless.
const trustStore = new pi.ProjectTrustStore(agentDir);
const projectTrustedFor = (dir) => parsed.projectTrustOverride ?? trustStore.get(dir) === true;
const startupSettings = () => {
  const s = pi.SettingsManager.create(cwd, runtimeDir, { projectTrusted: projectTrustedFor(cwd) });
  // main.js:543-545
  if (mode === "interactive" && parsed.useTheme !== undefined) s.applyOverrides({ theme: parsed.useTheme });
  return s;
};

${piModelSelectionSource}
const createRuntime = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
  const settingsManager = pi.SettingsManager.create(cwd, runtimeDir, { projectTrusted: projectTrustedFor(cwd) });
  const services = await pi.createAgentSessionServices({
    cwd, agentDir, modelRuntime, settingsManager,
    // main.js:607: Pi checks extension flags against the loaded extensions (Unknown option) and types them.
    extensionFlagValues: parsed.unknownFlags,
    resourceLoaderOptions: {
      noExtensions: true,
      additionalExtensionPaths: extensionPaths,
      extensionFactories,
      noSkills: true,
      additionalSkillPaths: skillPaths,
      noPromptTemplates: true,
      additionalPromptTemplatePaths: promptTemplatePaths,
      noThemes: true,
      additionalThemePaths: themePaths,
      noContextFiles: true,
      // main.js:642-643
      systemPrompt: parsed.systemPrompt,
      appendSystemPrompt: parsed.appendSystemPrompt,
    },
  });
  const diagnostics = [...services.diagnostics];
  // As Pi's CLI (dist/main.js:652-659): extension load failures are fatal startup errors.
  const loaded = services.resourceLoader.getExtensions();
  for (const e of loaded.errors) diagnostics.push({ type: "error", message: "Failed to load extension \"" + e.path + "\": " + e.error });
  for (const w of loaded.warnings ?? []) diagnostics.push({ type: "warning", message: "Extension package \"" + w.path + "\": " + w.warning });
  const hasExistingSession = sessionManager.buildSessionContext().messages.length > 0;
  const selected = await selectPiModel(pi, parsed, modelRuntime, services.settingsManager, config.defaults ?? {}, diagnostics, { hasExistingSession, metadataOnly });
  if (selected.refusal) fail(1, selected.refusal);
  const { model, thinkingLevel, scopedModels, cliThinkingFromModel } = selected;
  const created = await pi.createAgentSessionFromServices({
    services, sessionManager, sessionStartEvent, model, thinkingLevel, scopedModels,
    tools: parsed.tools ? [...parsed.tools] : undefined,
    excludeTools: parsed.excludeTools ? [...parsed.excludeTools] : undefined,
    // main.js:427-432
    noTools: parsed.noTools ? "all" : parsed.noBuiltinTools ? "builtin" : undefined,
  });
  // main.js:690-693: re-apply a CLI thinking level so it is clamped/persisted like Pi's CLI.
  if (created.session.model && (parsed.thinking !== undefined || cliThinkingFromModel)) created.session.setThinkingLevel(created.session.thinkingLevel);
  return { ...created, services, diagnostics };
};

// Session selection (main.js:188-352), always inside config.sessionDir.
const sessionDir = config.sessionDir;
const { SessionManager } = pi;
const promptConfirm = (message) => new Promise((done) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.question(message + " [y/N] ", (answer) => { rl.close(); done(["y", "yes"].includes(answer.toLowerCase())); });
});
const orExit = (action) => { try { return action(); } catch (error) { fail(1, error instanceof Error ? error.message : String(error)); } };
const findLocal = (id) => SessionManager.findById(cwd, id, sessionDir);
// resolveSessionPath (main.js:192-216); a path is accepted only for --fork (read-only source).
const resolveSession = async (arg) => {
  if (arg.includes("/") || arg.includes("\\") || arg.endsWith(".jsonl")) return { type: "path", path: resolvePath(arg, cwd) };
  const exact = findLocal(arg);
  if (exact) return { type: "local", path: exact };
  const localMatch = (await SessionManager.list(cwd, sessionDir)).find((s) => s.id.startsWith(arg));
  if (localMatch) return { type: "local", path: localMatch.path };
  const all = await SessionManager.listAll(sessionDir);
  const globalMatch = all.find((s) => s.id === arg) ?? all.find((s) => s.id.startsWith(arg));
  if (globalMatch) return { type: "global", path: globalMatch.path, cwd: globalMatch.cwd };
  return { type: "not_found" };
};
const createSessionManager = async () => {
  if (parsed.noSession || metadataOnly) return SessionManager.inMemory(cwd, parsed.sessionId !== undefined ? { id: parsed.sessionId } : undefined);
  if (parsed.fork) {
    if (parsed.sessionId && findLocal(parsed.sessionId)) fail(1, "Session already exists with id '" + parsed.sessionId + "'");
    const r = await resolveSession(parsed.fork);
    if (r.type === "not_found") fail(1, "No session found matching '" + parsed.fork + "'");
    return orExit(() => SessionManager.forkFrom(r.path, cwd, sessionDir, { id: parsed.sessionId }));
  }
  if (parsed.session) {
    const r = await resolveSession(parsed.session);
    if (r.type === "not_found") fail(1, "No session found matching '" + parsed.session + "'");
    if (r.type === "global") {
      process.stdout.write("Session found in different project: " + r.cwd + "\n");
      if (!(await promptConfirm("Fork this session into current directory?"))) { process.stdout.write("Aborted.\n"); process.exit(0); }
      return orExit(() => SessionManager.forkFrom(r.path, cwd, sessionDir));
    }
    return orExit(() => SessionManager.open(r.path, sessionDir));
  }
  if (parsed.resume) {
    const { selectSession } = await internal("cli/session-picker.js");
    const { stopThemeWatcher } = await internal("modes/interactive/theme/theme.js");
    try {
      const selected = await selectSession(
        (onProgress, signal) => SessionManager.list(cwd, sessionDir, onProgress, signal),
        (onProgress, signal) => SessionManager.listAll(sessionDir, onProgress, signal),
        startupSettings(),
      );
      if (!selected) { process.stdout.write("No session selected\n"); process.exit(0); }
      return SessionManager.open(selected, sessionDir);
    } finally { stopThemeWatcher(); }
  }
  if (parsed.continue) return SessionManager.continueRecent(cwd, sessionDir);
  if (parsed.sessionId) {
    const existing = findLocal(parsed.sessionId);
    if (existing) return SessionManager.open(existing, sessionDir);
    process.stderr.write("Warning: No project session found with id '" + parsed.sessionId + "'; creating a new session with that id.\n");
  }
  return SessionManager.create(cwd, sessionDir, { id: parsed.sessionId });
};
let sessionManager = await createSessionManager();
// main.js:556-569 (session-cwd.js): a stored cwd that no longer exists.
{
  const file = sessionManager.getSessionFile();
  const storedCwd = sessionManager.getCwd();
  if (file && storedCwd && !existsSync(storedCwd)) {
    const issue = { sessionFile: file, sessionCwd: storedCwd, fallbackCwd: cwd };
    if (mode !== "interactive") fail(1, "Stored session working directory does not exist: " + storedCwd + "\nSession file: " + file + "\nCurrent working directory: " + cwd);
    const { showStartupSelector } = await internal("cli/startup-ui.js");
    const selected = await showStartupSelector(startupSettings(), "cwd from session file does not exist\n" + issue.sessionCwd + "\n\ncontinue in current cwd\n" + issue.fallbackCwd, [
      { label: "Continue", value: issue.fallbackCwd },
      { label: "Cancel", value: undefined },
    ]);
    if (!selected) process.exit(0);
    sessionManager = SessionManager.open(file, sessionDir, selected);
  }
}
// main.js:570-577
if (parsed.name !== undefined) {
  if (!parsed.name.trim()) fail(1, "--name requires a non-empty value");
  sessionManager.appendSessionInfo(parsed.name.trim());
}
const runtime = await pi.createAgentSessionRuntime(createRuntime, { cwd: sessionManager.getCwd(), agentDir, sessionManager });

// --help after the runtime exists so loaded extensions' flags are listed (main.js:712-719).
if (parsed.help) {
  const { printHelp } = await internal("cli/args.js");
  printHelp(runtime.services.resourceLoader.getExtensions().extensions.flatMap((e) => Array.from(e.flags.values())));
  process.stdout.write("\nhprof Pi host (Pi " + pi.VERSION + "): every option above is accepted, except\n" +
    config.refusedOptions.map((o) => "  " + o.names.join(", ") + ": " + o.reason + "\n").join("") +
    "  subcommands " + config.refusedSubcommands.map((s) => s.name).join(", ") + ": run ordinary pi\n" +
    "  -e accepts local paths, builtin:codemode and builtin:tool-search; --session accepts ids from this profile's session store\n" +
    "  --no-mcp also drops the profile's MCP servers for this run\n");
  process.exit(0);
}
// --list-models (main.js:720-725)
if (parsed.listModels !== undefined) {
  const { listModels } = await internal("cli/list-models.js");
  await listModels(runtime.services.modelRuntime, typeof parsed.listModels === "string" ? parsed.listModels : undefined, AbortSignal.timeout(15000));
  process.exit(0);
}

const errors = runtime.diagnostics.filter((d) => d.type === "error");
for (const d of runtime.diagnostics) process.stderr.write((d.type === "error" ? "Error: " : "Warning: ") + d.message + "\n");
if (errors.length > 0) process.exit(1);

if (mode !== "interactive" && !runtime.session.model) fail(1, "no model available; check the base models.json/auth.json and profile model preferences");
if (mode === "rpc") {
  await pi.runRpcMode(runtime);
} else {
  // Piped stdin (main.js:52-68,726-733) + @file arguments + first message (main.js:171-183).
  let stdinContent;
  if (!process.stdin.isTTY) {
    stdinContent = await new Promise((done) => {
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => { data += chunk; });
      process.stdin.on("end", () => done(data.trim() || undefined));
      process.stdin.resume();
    });
  }
  const { buildInitialMessage } = await internal("cli/initial-message.js");
  let fileText;
  let fileImages;
  if (parsed.fileArgs.length > 0) {
    const { processFileArguments } = await internal("cli/file-processor.js");
    // AgentSession resizes these after extension hooks select the request model (main.js:175).
    ({ text: fileText, images: fileImages } = await processFileArguments(parsed.fileArgs, { autoResizeImages: false }));
  }
  const { initialMessage, initialImages } = buildInitialMessage({ parsed, fileText, fileImages, stdinContent });
  if (mode === "interactive") {
    await new pi.InteractiveMode(runtime, {
      modelFallbackMessage: runtime.modelFallbackMessage,
      initialMessage, initialImages, initialMessages: parsed.messages,
      verbose: parsed.verbose, tuiMode: parsed.tuiMode, initialThemeSetting: parsed.useTheme,
    }).run();
  } else {
    const code = await pi.runPrintMode(runtime, { mode: mode === "json" ? "json" : "text", messages: parsed.messages, initialMessage, initialImages });
    process.exit(code);
  }
}
`
