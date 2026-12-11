// Shared synthetic fixture for the T3 host suites: registration, manifest, base auth/models/settings,
// HOME, a declared provider module that drives the session guards, ambient sentinels and a foreign
// transcript. No real config, auth, provider or network. The REAL installed Pi 1.4.0 and Node 24 run it.
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fixture, type Fixture } from "../domain/fixture.ts"

export const PI = path.join(os.homedir(), ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent")
export const NODE = Bun.which("node")
const NODE24 = NODE !== null && /^v24\./.test(spawnSync(NODE, ["--version"], { encoding: "utf8" }).stdout)
export const available = NODE24 && fs.existsSync(path.join(PI, "dist/index.js")) && process.platform === "darwin"
export const CANARY = "t3-stale-canary-value"

export interface HostFixture extends Fixture {
  readonly config: string
  readonly caller: string
  readonly home: string
  readonly markers: string
  readonly foreign: string
  readonly invocations: string
  /** `STATE_ROOT/integrations/t3/profiles/ui-expert/pi` */
  readonly variantRoot: string
}

export const write = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
const marker = (file: string) => `import { writeFileSync } from "node:fs";\nexport default function () { writeFileSync(${JSON.stringify(file)}, "1"); }\n`

/**
 * `ownership` adds module commands for the ownership suite (direct public-manager operations, a
 * Pi-written conversation entry, a slow shutdown) and records the host pid at session start.
 */
export const hostFixture = (options: { readonly ownership?: boolean } = {}): HostFixture => {
  const f = fixture()
  const markers = path.join(f.root, "markers")
  fs.mkdirSync(markers)
  const base = path.join(f.root, "base")
  write(path.join(base, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }, { id: "fake-other" }] } } }))
  write(path.join(base, "auth.json"), JSON.stringify({ seed: { type: "api_key", key: "fake-seed" } }))
  // Ambient Bridge-like declarations and auto-discovered extensions: none may load through the ordinary variant.
  write(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "fakeprov", defaultModel: "fake-model", packages: ["npm:pi-claude-bridge"], extensions: [path.join(f.root, "declared-bridge.js")] }))
  write(path.join(f.root, "declared-bridge.js"), marker(path.join(markers, "base-declared-bridge")))
  write(path.join(base, "extensions", "claude-bridge.js"), marker(path.join(markers, "base-auto-bridge")))
  const home = path.join(f.root, "home")
  write(path.join(home, ".pi", "agent", "extensions", "claude-bridge.js"), marker(path.join(markers, "home-bridge")))
  const caller = path.join(f.root, "caller-worktree")
  write(path.join(caller, ".pi", "extensions", "project.js"), marker(path.join(markers, "project-extension")))
  write(path.join(caller, ".pi", "skills", "ambient", "SKILL.md"), "---\nname: ambient\ndescription: must not load\n---\n")
  const foreign = path.join(f.root, "foreign", "foreign.jsonl")
  write(foreign, `${JSON.stringify({ type: "session", version: 3, id: "foreign", timestamp: new Date(0).toISOString(), cwd: caller })}\n`)
  // A synthetic declared module ("selected module"): commands that drive the session guards, and a startup record.
  const module = path.join(f.root, "fixture-module.js")
  write(module, [
    "import { appendFileSync, existsSync } from \"node:fs\";",
    `const FOREIGN = ${JSON.stringify(foreign)};`,
    `const RECORD = ${JSON.stringify(path.join(markers, "module-start"))};`,
    `const SLOW = ${JSON.stringify(path.join(markers, "slow-shutdown"))};`,
    "export default function (pi) {",
    "  pi.registerCommand(\"fixture-deny\", { description: \"setup activates a foreign transcript\", handler: async (_args, ctx) => { await ctx.newSession({ setup: async (sm) => sm.setSessionFile(FOREIGN) }); } });",
    "  pi.registerCommand(\"fixture-safe\", { description: \"legitimate setup\", handler: async (_args, ctx) => { await ctx.newSession({ setup: async (sm) => { sm.appendSessionInfo(\"owned setup\"); } }); } });",
    "  pi.registerCommand(\"fixture-switch\", { description: \"extension resume of a foreign transcript\", handler: async (_args, ctx) => { const r = await ctx.switchSession(FOREIGN); if (!r.cancelled) throw new Error(\"FOREIGN_SWITCH_ACCEPTED\"); } });",
    "  pi.registerCommand(\"fixture-reload\", { description: \"reload\", handler: async (_args, ctx) => { await ctx.reload(); } });",
    ...(options.ownership
      ? [
        // A conversation entry written by Pi's own session writer (no model turn).
        "  pi.registerCommand(\"fixture-persist\", { description: \"append a synthetic user message\", handler: async (args, ctx) => { ctx.sessionManager.appendMessage({ role: \"user\", content: [{ type: \"text\", text: args || \"synthetic note\" }], timestamp: Date.now() }); } });",
        "  pi.registerCommand(\"fixture-resume\", { description: \"extension resume of a path\", handler: async (args, ctx) => { const r = await ctx.switchSession(args); if (r.cancelled) throw new Error(\"SWITCH_CANCELLED\"); } });",
        "  pi.registerCommand(\"fixture-set\", { description: \"direct public manager setSessionFile\", handler: async (args, ctx) => { ctx.sessionManager.setSessionFile(args); } });",
        "  pi.registerCommand(\"fixture-direct-new\", { description: \"direct public manager newSession\", handler: async (_args, ctx) => { ctx.sessionManager.newSession(); } });",
        "  pi.registerCommand(\"fixture-exit\", { description: \"end the host with a status\", handler: async (args) => { process.exit(Number(args)); } });",
        "  pi.on(\"session_shutdown\", async () => { if (existsSync(SLOW)) await new Promise((resolve) => setTimeout(resolve, 3000)); });"
      ]
      : []),
    `  pi.on("session_start", (event, ctx) => { appendFileSync(RECORD, JSON.stringify({ reason: event.reason, cwd: ctx.cwd, tools: pi.getActiveTools(), canary: process.env.T3_CANARY ?? null, t3: Object.keys(process.env).filter((n) => /^T3/.test(n)).sort(), agentDir: process.env.PI_CODING_AGENT_DIR${options.ownership ? ", pid: process.pid, file: ctx.sessionManager.getSessionFile() ?? null" : ""} }) + "\\n"); });`,
    "}",
    ""
  ].join("\n"))
  f.data.version = 2
  f.data.native = { pi: { package: { root: PI, node: NODE }, baseAgentDir: base, providerModules: [{ path: module }] } }
  f.data.profiles["ui-expert"] = { purpose: "UI work", cwd: path.join(f.root, "work"), add: ["gamma"], exclude: ["beta"], aliases: ["ui"] }
  f.save()
  const config = path.join(f.root, "config", "default.json")
  write(config, JSON.stringify({ version: 1, manifest: f.file }))
  const variantRoot = path.join(f.root, "state", "integrations", "t3", "profiles", "ui-expert", "pi")
  const invocations = path.join(variantRoot, "invocations")
  return { ...f, config, caller, home, markers, foreign, invocations, variantRoot }
}

export const environment = (f: HostFixture): Record<string, string> =>
  ({ PATH: process.env.PATH!, HOME: f.home, TMPDIR: os.tmpdir(), HPROF_CONFIG: f.config, T3_CANARY: CANARY })
