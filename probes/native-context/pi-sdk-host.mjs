#!/usr/bin/env node
// Bounded Pi SDK host used by the disposable probe.
// Uses ONLY the public "." export of @earendil-works/pi-coding-agent (dist/index.js).
//
// Private agent dir: PI_CODING_AGENT_DIR (set by the launcher) -> settings, resources, sessions,
// trust, keybindings, logs, MCP config/auth all stay profile-private.
// Shared identity: ModelRuntime.create({authPath, modelsPath}) on the BASE files, using the exact
// lexical path ordinary sessions use (join(baseAgentDir, "auth.json")), so the native
// proper-lockfile identity is the same as an ordinary `pi` on that base dir.
//
//   HPROF_PI_PACKAGE=<pkg> node pi-sdk-host.mjs --base-agent-dir <dir> --mode interactive|rpc|print|json [--login-api-key <provider>]
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const pkg = process.env.HPROF_PI_PACKAGE;
const baseAgentDir = opt("--base-agent-dir");
const mode = opt("--mode") ?? "interactive";
if (!pkg || !baseAgentDir || !process.env.PI_CODING_AGENT_DIR) {
  console.error("pi-sdk-host: HPROF_PI_PACKAGE, PI_CODING_AGENT_DIR and --base-agent-dir are required");
  process.exit(2);
}
const pi = await import(pathToFileURL(join(pkg, "dist/index.js")).href);
const {
  ModelRuntime, SessionManager, SettingsManager, ProjectTrustStore, getAgentDir, createAgentSessionServices, createAgentSessionFromServices,
  createAgentSessionRuntime, createCodemodeExtension, createToolSearchExtension, createMcpExtension,
  InteractiveMode, runRpcMode, runPrintMode,
} = pi;

const agentDir = getAgentDir(); // private (PI_CODING_AGENT_DIR)
const cwd = process.cwd();
// One shared runtime across session replacements (new/switch/fork), bound to the BASE files.
const modelRuntime = await ModelRuntime.create({
  authPath: join(baseAgentDir, "auth.json"),
  modelsPath: join(baseAgentDir, "models.json"),
  signal: AbortSignal.timeout(15_000),
});

// Test-only hook: perform a real public-API credential write against the base auth.json.
const loginProvider = opt("--login-api-key");
if (loginProvider) {
  await modelRuntime.login(loginProvider, "api_key", { prompt: async () => process.env.HPROF_FAKE_KEY ?? "fake-key" });
  process.stdout.write(JSON.stringify({ loggedIn: loginProvider }));
  process.exit(0);
}

const createRuntime = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
  // Project trust comes from the PRIVATE trust store only; no interactive prompt in this host.
  // (The SDK's SettingsManager defaults projectTrusted to true, so this must be explicit.)
  const projectTrusted = new ProjectTrustStore(agentDir).get(cwd) === true;
  const services = await createAgentSessionServices({
    cwd, agentDir, modelRuntime,
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted }),
    resourceLoaderOptions: {
      extensionFactories: [createCodemodeExtension(), createToolSearchExtension(), createMcpExtension()],
    },
  });
  const created = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent });
  return { ...created, services, diagnostics: services.diagnostics };
};
const runtime = await createAgentSessionRuntime(createRuntime, {
  cwd, agentDir, sessionManager: SessionManager.create(cwd),
});

if (mode === "rpc") await runRpcMode(runtime);
else if (mode === "print" || mode === "json") process.exitCode = await runPrintMode(runtime, { mode: mode === "json" ? "json" : "text", messages: [] });
else await new InteractiveMode(runtime, {}).run();
