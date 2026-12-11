// Real Claude Code and Codex runs of the rendered MCP contributions: synthetic HOME/config roots,
// leak fixtures in every native MCP source, marker stdio + bearer-protected HTTP fixtures, fake keys
// on closed localhost ports (no sign-in, no real model request). Each CLI block skips with an
// explicit reason when the binary is unavailable.
import { afterAll, describe, expect, test } from "bun:test"
import { Result } from "effect"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { claudeMcpLaunchContribution } from "../../../src/native/claude/mcp.ts"
import { codexMcpLaunchContribution } from "../../../src/native/codex/mcp.ts"
import { selectMcp, validateMcpSelection, type McpProfileSelection } from "../../../src/native/pi/mcp.ts"
import { CLAUDE, claudeVersion, cliSkipReason, CODEX, codexFakeProvider, codexVersion, runClaude, runCodex } from "../../fixtures/mcp/cli-runs.ts"
import { type HttpFixture, NODE, readMarkers, startHttpFixture, stdioFixture } from "../../fixtures/mcp/pi-rpc.ts"

const ok = <A>(r: Result.Result<A, any>): A => {
  if (Result.isFailure(r)) throw new Error(`${r.failure.code}: ${r.failure.message}`)
  return r.success
}
const write = (file: string, body: unknown) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body, null, 2))
}
/** Pi-syntax literal with quotes, backslash, an escaped `$` and non-ASCII; must arrive verbatim. */
const NOTE_PI = `it's "q" \\ $$HOME é`
const NOTE = `it's "q" \\ $HOME é`

const claudeSkip = cliSkipReason("claude") ?? (!NODE ? "node is not on PATH" : undefined)
const codexSkip = cliSkipReason("codex") ?? (!NODE ? "node is not on PATH" : undefined)
if (claudeSkip) console.warn(`[claude-mcp-native] skipped: ${claudeSkip}`)
if (codexSkip) console.warn(`[codex-mcp-native] skipped: ${codexSkip}`)

const roots: Array<string> = []
const servers: Array<HttpFixture> = []
afterAll(() => {
  for (const s of servers) s.stop()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

/** Shared synthetic world: the hprof catalog plus fixtures; `tag` names the expected bearer token. */
const world = async (tag: string, profile?: McpProfileSelection) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `hprof-${tag}-mcp-`)))
  roots.push(root)
  const marker = join(root, "markers.jsonl")
  const selHttp = await startHttpFixture(marker, "sel-http", join(root, "sel.port"), { requireBearer: `synthetic-${tag}-http` })
  servers.push(selHttp)
  const serverCwd = join(root, "server-cwd")
  mkdirSync(serverCwd, { recursive: true })
  const selection = ok(validateMcpSelection({
    servers: {
      "sel-stdio": { ...stdioFixture(marker, "sel-stdio"), env: { HPROF_FIXTURE_TOKEN: "${HPROF_FIXTURE_TOKEN}", HPROF_FIXTURE_NOTE: NOTE_PI }, timeout: 30 },
      "sel-http": { url: selHttp.url, headers: { Authorization: "Bearer ${HPROF_HTTP_TOKEN}" } },
      unsel: stdioFixture(marker, "unsel")
    },
    base: ["sel-stdio", "sel-http"]
  }))
  const selected = ok(selectMcp(selection, profile))
  return {
    root,
    marker,
    selected,
    serverCwd,
    home: join(root, "home"),
    project: join(root, "project"),
    leak: (label: string) => stdioFixture(marker, label),
    spawned: () => readMarkers(marker).filter((m) => m.event === "spawned"),
    httpAuth: () => readMarkers(marker).filter((m) => m.label === "sel-http" && m.event === "request").map((m) => m.authorization)
  }
}

describe.skipIf(claudeSkip !== undefined)(`Claude Code strict MCP (${CLAUDE ? claudeVersion() : "absent"})`, () => {
  const claudeWorld = async (profile?: McpProfileSelection) => {
    const w = await world("claude", profile)
    const config = join(w.root, "claude-config")
    // Every native Claude MCP source holds a server that must stay off.
    write(join(config, ".claude.json"), {
      hasCompletedOnboarding: true,
      mcpServers: { userleak: { type: "stdio", ...w.leak("userleak") } },
      projects: { [w.project]: { mcpServers: { localleak: { type: "stdio", ...w.leak("localleak") } }, hasTrustDialogAccepted: true, enabledMcpjsonServers: ["projectleak"] } }
    })
    write(join(w.project, ".mcp.json"), { mcpServers: { projectleak: { type: "stdio", ...w.leak("projectleak") } } })
    write(join(w.project, ".claude", "settings.json"), { enableAllProjectMcpServers: true })
    const plugin = join(w.root, "plugin")
    write(join(plugin, ".claude-plugin", "plugin.json"), { name: "hprof-leak-plugin", version: "0.0.0", description: "leak" })
    write(join(plugin, ".mcp.json"), { mcpServers: { pluginleak: { type: "stdio", ...w.leak("pluginleak") } } })

    const c = ok(claudeMcpLaunchContribution(w.selected))
    const generation = join(w.root, "generation")
    for (const f of c.generated) write(join(generation, f.relative), f.content)
    const args = c.args.map((a) => (typeof a === "string" ? a : join(generation, a.generated)))
    // Forwarded args follow the contribution: a positional prompt (proving --mcp-config didn't swallow it) and a plugin (MCP-bundling).
    const run = await runClaude([...args, "probe", "--plugin-dir", plugin], {
      cwd: w.project,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: w.home,
        CLAUDE_CONFIG_DIR: config,
        ANTHROPIC_API_KEY: "sk-ant-fake-hprof-test",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        HPROF_FIXTURE_TOKEN: "synthetic-claude-stdio",
        HPROF_HTTP_TOKEN: "synthetic-claude-http"
      }
    })
    const init = run.events.find((e) => e.type === "system" && e.subtype === "init")
    return { w, c, run, init }
  }

  test("selected servers only: user/local/project/plugin MCP suppressed; ${VAR} expanded; prompt not swallowed", async () => {
    const { w, init, run } = await claudeWorld()
    expect(init, run.stderr).toBeDefined()
    expect(init.mcp_servers.map((s: any) => [s.name, s.status]).sort()).toEqual([["sel-http", "connected"], ["sel-stdio", "connected"]])
    expect(init.tools.filter((t: string) => t.startsWith("mcp__")).sort()).toEqual(["mcp__sel-http__echo", "mcp__sel-stdio__echo"])
    const spawned = w.spawned()
    expect(spawned.map((m) => m.label)).toEqual(["sel-stdio"])
    expect((spawned[0] as any).env).toEqual({ HPROF_FIXTURE_TOKEN: "synthetic-claude-stdio", HPROF_FIXTURE_NOTE: NOTE })
    expect(new Set(w.httpAuth())).toEqual(new Set(["Bearer synthetic-claude-http"]))
  }, 60_000)

  test("empty selection: strict with no servers starts nothing", async () => {
    const { w, init, c } = await claudeWorld({ add: [], exclude: ["sel-stdio", "sel-http"] })
    expect(JSON.parse(c.generated[0]!.content)).toEqual({ mcpServers: {} })
    expect(init.mcp_servers).toEqual([])
    expect(w.spawned()).toEqual([])
    expect(w.httpAuth()).toEqual([])
  }, 60_000)
})

describe.skipIf(codexSkip !== undefined)(`Codex exec strict MCP (${CODEX ? codexVersion() : "absent"})`, () => {
  const codexWorld = async (profile?: McpProfileSelection, cwd?: boolean) => {
    const w = await world("codex", profile)
    const codexHome = join(w.root, "codex-home")
    const toml = (label: string) => `command = ${JSON.stringify(NODE)}\nargs = ${JSON.stringify(w.leak(label).args)}\n`
    // User config (also trusts the project) and project config each hold a server that must stay off.
    write(join(codexHome, "config.toml"), `[projects.${JSON.stringify(w.project)}]\ntrust_level = "trusted"\n\n[mcp_servers.userleak]\n${toml("userleak")}`)
    write(join(w.project, ".codex", "config.toml"), `[mcp_servers.projectleak]\n${toml("projectleak")}`)
    write(join(w.project, ".git", "HEAD"), "ref: refs/heads/main\n")
    const selected = cwd
      ? w.selected.map((s) => (s.name === "sel-stdio" ? { ...s, config: { ...s.config, cwd: w.serverCwd } } : s))
      : w.selected
    const c = ok(codexMcpLaunchContribution(selected))
    const run = await runCodex([...codexFakeProvider("HPROF_FAKE_KEY"), ...c.exec.args, "probe"], {
      cwd: w.project,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: w.home,
        CODEX_HOME: codexHome,
        HPROF_FAKE_KEY: "fake-not-a-key",
        HPROF_FIXTURE_TOKEN: "synthetic-codex-stdio",
        HPROF_HTTP_TOKEN: "synthetic-codex-http"
      }
    })
    return { w, c, run }
  }

  test("selected servers only: user/project MCP ignored; env_vars, literal env and bearer_token_env_var reach servers", async () => {
    const { w, run } = await codexWorld(undefined, true)
    const spawned = w.spawned()
    expect(spawned.map((m) => m.label), run.stderr).toEqual(["sel-stdio"])
    expect((spawned[0] as any).env).toEqual({ HPROF_FIXTURE_TOKEN: "synthetic-codex-stdio", HPROF_FIXTURE_NOTE: NOTE })
    expect((spawned[0] as any).cwd).toBe(w.serverCwd)
    expect(w.httpAuth().length).toBeGreaterThan(0)
    expect(new Set(w.httpAuth())).toEqual(new Set(["Bearer synthetic-codex-http"]))
  }, 60_000)

  test("empty selection: --ignore-user-config alone starts nothing", async () => {
    const { w, c } = await codexWorld({ add: [], exclude: ["sel-stdio", "sel-http"] })
    expect(c.exec.args).toEqual(["--ignore-user-config"])
    expect(w.spawned()).toEqual([])
    expect(w.httpAuth()).toEqual([])
  }, 60_000)
})
