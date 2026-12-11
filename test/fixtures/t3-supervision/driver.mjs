// Test-only entry: hprof's guarded public Pi SDK composition (hprof-pi-session.mjs, written next to
// this file from src/native/pi/session-host.ts) with explicit extensions only, default builtin
// tools, an in-memory session and stock runRpcMode. Mirrors how a real-session host loads T3's hook.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { composeGuardedRuntime, memoryOnlyPolicy, selectPiModel } from "./hprof-pi-session.mjs";

const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
const pi = await import(pathToFileURL(join(config.piPackage, "dist", "index.js")).href);
const agentDir = process.env.PI_CODING_AGENT_DIR;
const modelRuntime = await pi.ModelRuntime.create({
  authPath: join(config.baseAgentDir, "auth.json"),
  modelsPath: join(config.baseAgentDir, "models.json"),
  modelsStorePath: join(agentDir, "models-store.json"),
});
const { runtime } = await composeGuardedRuntime(pi, {
  cwd: process.cwd(), agentDir, modelRuntime, settings: {},
  skillPaths: [], extensionPaths: config.extensions, extensionFactories: [],
  startup: { kind: "memory" },
  selectModel: async (services, diagnostics) => {
    const selected = await selectPiModel(pi, { provider: "fakeprov", model: "fake-model" }, modelRuntime, services.settingsManager, {}, diagnostics);
    if (selected.refusal) throw new Error(selected.refusal);
    return selected;
  },
}, memoryOnlyPolicy);
for (const d of runtime.diagnostics) process.stderr.write(d.type + ": " + d.message + "\n");
if (runtime.diagnostics.some((d) => d.type === "error")) process.exit(1);
if (!runtime.session.model) { process.stderr.write("no model\n"); process.exit(1); }
await pi.runRpcMode(runtime);
