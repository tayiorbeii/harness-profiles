// Test driver: ONE real writer process. Composes the GENERATED guarded runtime (hprof-pi-session.mjs) on
// the real public Pi SDK with the GIVEN ownership module (production or a deliberately broken copy), resumes
// `file` in `cwd`, appends a Pi-written user message, prints one JSON line, then holds the session until
// stdin closes. Synthetic auth/models only; no provider, network or model turn.
// argv: <pi package root> <session library> <ownership module> <variant root> <cwd> <file> <invocation id>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [pkg, library, ownership, variantRoot, cwd, file, invocation] = process.argv.slice(2);
const pi = await import(pathToFileURL(join(pkg, "dist/index.js")).href);
const lib = await import(pathToFileURL(library).href);
const own = await import(pathToFileURL(ownership).href);
const scratch = join(variantRoot, "..", "writer-" + invocation);
mkdirSync(join(scratch, "agent"), { recursive: true });
writeFileSync(join(scratch, "auth.json"), "{}");
writeFileSync(join(scratch, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }] } } }));
const sessionsDir = join(variantRoot, "sessions");
const policy = own.createSessionPolicy({ sessionsDir, ownersDir: join(variantRoot, "session-owners"), profile: "ui-expert", variant: "pi", cwd, invocation });
process.on("exit", () => policy.dispose());
const modelRuntime = await pi.ModelRuntime.create({ authPath: join(scratch, "auth.json"), modelsPath: join(scratch, "models.json"), modelsStorePath: join(scratch, "agent", "models-store.json") });
const report = (o) => process.stdout.write(JSON.stringify(o) + "\n");
try {
  const { runtime } = await lib.composeGuardedRuntime(pi, {
    cwd, agentDir: join(scratch, "agent"), modelRuntime,
    settings: { defaultProvider: "fakeprov", defaultModel: "fake-model", packages: [], extensions: [], skills: [] },
    skillPaths: [], extensionPaths: [], extensionFactories: [], noTools: "all",
    startup: file === "fresh" ? { kind: "fresh", dir: sessionsDir } : { kind: "file", file, dir: sessionsDir },
    report: () => undefined,
    selectModel: async (services, diagnostics) => lib.selectPiModel(pi, {}, modelRuntime, services.settingsManager, {}, diagnostics),
  }, policy);
  runtime.session.sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "writer " + invocation }], timestamp: Date.now() });
  report({ active: runtime.session.sessionManager.getSessionFile(), pid: process.pid });
} catch (error) {
  report({ refused: (error && error.code) || String(error) });
  process.exit(3);
}
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
