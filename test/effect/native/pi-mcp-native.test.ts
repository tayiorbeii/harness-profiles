// Real Pi 1.4.0 runs (synthetic HOME/agent/project, PI_OFFLINE=1, no model request, localhost
// fixtures only) driven by the module's own launch contribution, on three hosting routes:
//   base-agent-dir  CLI, PI_CODING_AGENT_DIR = canonical base (experimental; shared MCP OAuth)
//   private-cli     CLI, PI_CODING_AGENT_DIR = private dir (private MCP OAuth)
//   sdk-host        the generated hprof Pi host (src/native/pi/context-host.ts via piLaunchContribution),
//                   private agent dir + base auth/models (private MCP OAuth)
// Both HTTP fixtures REQUIRE a bearer token, so a connection proves which OAuth store was used.
// Skips with an explicit reason when the installed Pi 1.4.0 is unavailable.
import { BunFileSystem } from "@effect/platform-bun"
import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PI_HOST_FILE } from "../../../src/native/pi/context-host.ts"
import { describePiContext, inspectPiContext, piLaunchContribution, resolvePiPolicy } from "../../../src/native/pi/context.ts"
import { piMcpLaunchContribution, selectMcp, validateMcpSelection, type McpProfileSelection } from "../../../src/native/pi/mcp.ts"
import {
  type HttpFixture,
  NODE,
  PI_RELEASE,
  piUnavailableReason,
  readMarkers,
  runPiRpc,
  startHttpFixture,
  stdioFixture,
  writeInspector
} from "../../fixtures/mcp/pi-rpc.ts"

const skipReason = piUnavailableReason()
if (skipReason) console.warn(`[pi-mcp-native] skipped: ${skipReason}`)

type Route = "base-agent-dir" | "private-cli" | "sdk-host"
const CURATED = ["--no-session", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve"]
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex")
const ok = <A>(r: Result.Result<A, any>): A => {
  if (Result.isFailure(r)) throw new Error(`${r.failure.code}: ${r.failure.message}`)
  return r.success
}

describe.skipIf(skipReason !== undefined)("Pi 1.4.0 curated MCP launch (real pi)", () => {
  const roots: Array<string> = []
  const servers: Array<HttpFixture> = []
  afterAll(() => {
    for (const server of servers) server.stop()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })

  /** Materialize the native worker's generated host for this generation, with the MCP contribution plugged in. */
  const sdkHost = async (
    base: string,
    privateDir: string,
    generation: string,
    mcp: ReturnType<typeof piMcpLaunchContribution>,
    inspector: string
  ) => {
    const policy = resolvePiPolicy({ baseAgentDir: base, package: { root: PI_RELEASE, node: NODE! }, providerModules: [] })
    const facts = await Effect.runPromise(inspectPiContext(policy, {}).pipe(Effect.provide(BunFileSystem.layer)))
    const description = describePiContext(policy, facts, {}, privateDir)
    expect(description.route).toBe("sdk-host")
    expect(description.privateAgentDir).toBe(privateDir)
    const result = piLaunchContribution(description, {
      target: { executable: "pi", prefixArgs: [] },
      skills: [],
      profilePreferences: {},
      mcp: { extensions: [...mcp.extensions, inspector], builtins: mcp.builtins }
    })
    if (Result.isFailure(result)) throw new Error(`${result.failure.code}: ${result.failure.message}`)
    for (const file of result.success.generated) writeFileSync(join(generation, file.relative), file.content)
    writeFileSync(join(privateDir, "settings.json"), JSON.stringify(result.success.settings))
    writeFileSync(join(generation, "settings.json"), JSON.stringify(result.success.settings))
    return { entry: join(generation, PI_HOST_FILE), args: [] as Array<string> }
  }

  const world = async (options: {
    route: Route
    profile?: McpProfileSelection
    /** Stores that hold a sel-http token (default: both). The unsel-http token is always in both. */
    selTokenIn?: ReadonlyArray<"base" | "private">
    expectedPiVersion?: string
  }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-pi-mcp-")))
    roots.push(root)
    const [home, base, privateDir, project, generation] = ["home", "base-agent", "private-agent", "project", "generation"].map((d) => join(root, d)) as [
      string,
      string,
      string,
      string,
      string
    ]
    for (const dir of [home, base, privateDir, join(project, ".pi"), generation]) mkdirSync(dir, { recursive: true })
    // Synthetic identity the sdk-host requires (fake provider on a closed port; no request is sent).
    writeFileSync(join(base, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }] } } }))
    writeFileSync(join(base, "auth.json"), JSON.stringify({}))
    writeFileSync(join(base, "settings.json"), JSON.stringify({ defaultProvider: "fakeprov", defaultModel: "fake-model" }))
    const marker = join(root, "markers.jsonl")
    const store = options.route === "base-agent-dir" ? "base" : "private"
    const selHttp = await startHttpFixture(marker, "sel-http", join(root, "sel.port"), { requireBearer: `synthetic-${store}-sel` })
    const unselHttp = await startHttpFixture(marker, "unsel-http", join(root, "unsel.port"), { requireBearer: `synthetic-${store}-unsel` })
    servers.push(selHttp, unselHttp)

    // Ordinary-session config in base and project: must never contribute servers.
    writeFileSync(
      join(base, "mcp.json"),
      JSON.stringify({ mcpServers: { baseleak: stdioFixture(marker, "baseleak"), alpha: stdioFixture(marker, "alpha-base"), "unsel-http": { url: unselHttp.url } } })
    )
    writeFileSync(
      join(project, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { projectleak: stdioFixture(marker, "projectleak"), alpha: stdioFixture(marker, "alpha-project") } })
    )
    const selTokenIn = options.selTokenIn ?? ["base", "private"]
    for (const [dir, tag] of [[base, "base"], [privateDir, "private"]] as const) {
      writeFileSync(
        join(dir, "mcp-auth.json"),
        JSON.stringify({
          ...(selTokenIn.includes(tag) ? { [`mcp__sel_http|${new URL(selHttp.url)}`]: { tokens: { access_token: `synthetic-${tag}-sel`, token_type: "Bearer" } } } : {}),
          [`mcp__unsel_http|${new URL(unselHttp.url)}`]: { tokens: { access_token: `synthetic-${tag}-unsel`, token_type: "Bearer" } }
        })
      )
    }
    const hashes = () => [base, privateDir].flatMap((dir) => [sha(join(dir, "mcp-auth.json"))]).concat(sha(join(base, "mcp.json")))
    const before = hashes()

    // hprof catalog: `unsel` and `fresh` are reviewed but not selected.
    const selection = ok(validateMcpSelection({
      servers: {
        alpha: { ...stdioFixture(marker, "alpha", "echo", "secret_op"), exposure: "direct", toolExposure: { secret_op: "hidden" } },
        "sel-http": { url: selHttp.url, exposure: "direct" },
        "unsel-http": { url: unselHttp.url, exposure: "direct" },
        fresh: stdioFixture(marker, "fresh")
      },
      base: ["alpha", "sel-http"]
    }))
    const selected = ok(selectMcp(selection, options.profile))
    const agentDir = store === "base" ? base : privateDir
    const contribution = piMcpLaunchContribution(selected, {
      profileId: "probe",
      generationDir: generation,
      hosting: { agentDir, auth: store === "base" ? "shared" : "private" },
      ...(options.expectedPiVersion === undefined ? {} : { expectedPiVersion: options.expectedPiVersion })
    })
    for (const file of contribution.generated) writeFileSync(join(generation, file.relative), file.content, { mode: 0o600 })
    const inspector = join(root, "inspector.mjs")
    writeInspector(inspector)

    const env = { PATH: process.env.PATH ?? "", HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }
    const run = options.route === "sdk-host"
      ? await runPiRpc({ ...(await sdkHost(base, privateDir, generation, contribution, inspector)), cwd: project, env: { ...env, PI_CODING_AGENT_DIR: privateDir } })
      : await runPiRpc({ cwd: project, args: [...CURATED, ...contribution.requiredArgs, ...contribution.args, "-e", inspector], env })
    const markers = readMarkers(marker)
    return {
      run,
      contribution,
      spawned: [...new Set(markers.filter((m) => m.event === "spawned").map((m) => m.label))].sort(),
      requests: (label: string) => markers.filter((m) => m.label === label && m.event === "request"),
      storesAndBaseConfigUnchanged: JSON.stringify(hashes()) === JSON.stringify(before),
      mcpCommandPaths: run.commands.filter((c) => c.name === "mcp").map((c) => c.path)
    }
  }

  for (const route of ["base-agent-dir", "private-cli", "sdk-host"] as const) {
    const store = route === "base-agent-dir" ? "base" : "private"

    test(`${route}: only selected servers start; ${store} OAuth store used; base/project config and excluded credentials ignored`, async () => {
      const w = await world({ route })
      expect(w.run.exitedEarly).toBeUndefined()
      expect(w.mcpCommandPaths).toEqual([w.contribution.module])
      expect(w.spawned).toEqual(["alpha"])
      const sel = w.requests("sel-http")
      expect(sel.length).toBeGreaterThan(0)
      expect(new Set(sel.map((m) => m.authorization))).toEqual(new Set([`Bearer synthetic-${store}-sel`]))
      expect(w.requests("unsel-http")).toEqual([])
      expect(w.run.status).toBe("alpha: connected, 2 tools (direct)\nsel-http: connected, 1 tools (direct)")
      expect(w.run.tools?.active.sort()).toEqual(["mcp__alpha__echo", "mcp__sel_http__echo"])
      expect(w.run.tools?.all.sort()).toEqual(["mcp__alpha__echo", "mcp__alpha__secret_op", "mcp__sel_http__echo"])
      expect(w.storesAndBaseConfigUnchanged).toBe(true)
    }, 60_000)

    test(`${route}: selected auth-required server without a token in the ${store} store needs sign-in; nothing signs in`, async () => {
      const w = await world({ route, selTokenIn: store === "base" ? ["private"] : ["base"] })
      expect(w.spawned).toEqual(["alpha"])
      expect(w.run.status).toBe("alpha: connected, 2 tools (direct)\nsel-http: needs sign-in, run /mcp login sel-http (direct)")
      expect(w.contribution.oauthServers.map((s) => s.name)).toEqual(["sel-http"])
      // Only the MCP endpoint was contacted (no OAuth discovery/registration), never with another store's token.
      for (const m of w.requests("sel-http")) {
        expect(m.path).toBe("/mcp")
        expect(m.authorization).toBe("<absent>")
      }
      expect(w.requests("unsel-http")).toEqual([])
      expect(w.storesAndBaseConfigUnchanged).toBe(true)
    }, 60_000)

    test(`${route}: empty selection starts and contacts nothing`, async () => {
      const w = await world({ route, profile: { add: [], exclude: ["alpha", "sel-http"] } })
      expect(w.contribution.generated).toEqual([])
      expect(w.mcpCommandPaths).toEqual([])
      expect(w.spawned).toEqual([])
      expect(w.requests("sel-http")).toEqual([])
      expect(w.requests("unsel-http")).toEqual([])
      expect(w.run.tools).toEqual({ active: [], all: [] })
    }, 60_000)
  }

  test("profile exclude: excluded server never spawns", async () => {
    const w = await world({ route: "base-agent-dir", profile: { add: [], exclude: ["alpha"] } })
    expect(w.spawned).toEqual([])
    expect(w.requests("sel-http").length).toBeGreaterThan(0)
    expect(w.run.tools?.all).toEqual(["mcp__sel_http__echo"])
  }, 60_000)

  for (const route of ["base-agent-dir", "sdk-host"] as const) {
    test(`${route}: another Pi version loads the selection anyway with one warning; unselected servers stay out`, async () => {
      const w = await world({ route, expectedPiVersion: "0.0.0-not-installed" })
      expect(w.run.exitedEarly).toBeUndefined()
      expect(w.run.stderr).toContain("hprof: MCP selection was verified for Pi 0.0.0-not-installed, not 1.4.0; loading it anyway")
      expect(w.requests("sel-http").length).toBeGreaterThan(0)
      expect(w.requests("unsel-http")).toEqual([])
    }, 60_000)
  }
})
