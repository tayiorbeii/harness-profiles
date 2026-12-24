import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { fixture } from "./domain/fixture.ts"

const main = path.resolve(import.meta.dir, "../../src/main.ts")
const fixtureToken = "synthetic-gateway-credential"

const world = () => {
  const f = fixture()
  f.data.version = 2
  f.data.stateRoot = path.join(f.root, "state with spaces")
  f.data.mcp = {
    servers: {
      docs: { url: "https://docs.example.invalid/mcp", headers: { Authorization: "Bearer ${FIXTURE_TOKEN}" } },
      excluded: { url: "https://excluded.example.invalid/mcp" }
    },
    base: ["docs", "excluded"]
  }
  f.data.profiles.dev.mcp = { add: [], exclude: ["excluded"] }
  fs.mkdirSync(path.join(f.root, "claude home"))
  fs.mkdirSync(path.join(f.root, "codex home"))
  f.write("claude home/settings.json", JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: fixtureToken } }))
  f.write("codex home/config.toml", 'model_provider = "fixture-provider"\n')
  f.write("codex home/auth.json", JSON.stringify({ OPENAI_API_KEY: fixtureToken }))
  const homeFiles = ["claude home/settings.json", "codex home/config.toml", "codex home/auth.json"]
  const snapshot = () => homeFiles.map((file) => fs.readFileSync(path.join(f.root, file), "utf8"))
  const before = snapshot()
  const command = (agent: string, ...args: Array<string>) => {
    const out = Bun.spawnSync([process.execPath, main, "t3-native", f.file, "dev", agent, "--json", ...args], {
      cwd: f.root,
      env: {
        PATH: process.env.PATH, HOME: f.root, FIXTURE_TOKEN: fixtureToken,
        CLAUDE_CONFIG_DIR: path.join(f.root, "claude home"), CODEX_HOME: path.join(f.root, "codex home")
      },
      stdout: "pipe", stderr: "pipe"
    })
    expect(snapshot()).toEqual(before)
    expect(out.stdout.toString() + out.stderr.toString()).not.toContain(fixtureToken)
    return out
  }
  return { ...f, command }
}

test.skipIf(process.platform === "win32")("T3 Claude prepares a plugin containing only the reviewed grants", () => {
  const f = world()
  const binary = path.join(f.root, "claude fixture")
  fs.writeFileSync(binary, '#!/bin/sh\nprintf "2.1.353 (Claude Code)\\n"\n', { mode: 0o755 })
  f.data.targets.claude = { executable: binary, env: ["FIXTURE_TOKEN"] }
  f.data.hooks = {
    definitions: {
      start: { agent: "claude", event: "SessionStart", command: process.execPath },
      tools: { agent: "claude", event: "PreToolUse", matcher: "mcp__docs__check|mcp__native__x|mcp__docs-old__.*", command: process.execPath, options: { if: "mcp__docs__check" } },
      own: { agent: "claude", event: "Stop", handler: { type: "mcp_tool", server: "docs", tool: "check" } },
      ambient: { agent: "claude", event: "Stop", handler: { type: "mcp_tool", server: "native", tool: "check" } },
      excluded: { agent: "claude", event: "SessionStart", command: "/absent" }
    },
    base: ["start", "own", "ambient", "excluded", "tools"]
  }
  f.data.profiles.dev.hooks = { add: [], exclude: ["excluded"] }
  f.save()
  const r = f.command("claude")
  expect(r.exitCode, r.stderr.toString()).toBe(0)
  const preview = JSON.parse(r.stdout.toString())
  expect(preview).toMatchObject({ applied: false, skills: ["alpha", "gamma"], hooks: ["ambient", "own", "start", "tools"], mcp: ["docs"], requiredMcpEnv: ["FIXTURE_TOKEN"] })
  expect(f.command("claude", "--apply", "--expect", "invalid").stderr.toString()).toContain("CONFIG_PREVIEW_REQUIRED")
  expect(fs.existsSync(f.data.stateRoot)).toBe(false)

  const apply = () => f.command("claude", "--apply", "--expect", preview.previewId)
  const result = apply()
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  const report = JSON.parse(result.stdout.toString())
  const generation = path.join(f.data.stateRoot, "integrations/t3/claude/dev/generations", preview.previewId)
  expect(report.launchArgs).toBe(`--plugin-dir "${generation}"`)
  const plugin = JSON.parse(fs.readFileSync(path.join(generation, ".claude-plugin/plugin.json"), "utf8"))
  expect(plugin).toEqual({
    name: "hprof-dev", version: "0.0.0",
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: `'${process.execPath}'` }] }],
      PreToolUse: [{
        matcher: "mcp__plugin_hprof-dev_docs__check|mcp__native__x|mcp__docs-old__.*",
        hooks: [{ type: "command", command: `'${process.execPath}'`, if: "mcp__plugin_hprof-dev_docs__check" }]
      }],
      // Claude Code finds a plugin's own server only by its namespaced name.
      Stop: [
        { hooks: [{ type: "mcp_tool", server: "native", tool: "check" }] },
        { hooks: [{ type: "mcp_tool", server: "plugin:hprof-dev:docs", tool: "check" }] }
      ]
    },
    mcpServers: { docs: { type: "http", url: "https://docs.example.invalid/mcp", headers: { Authorization: "Bearer ${FIXTURE_TOKEN}" } } }
  })
  expect(fs.readdirSync(path.join(generation, "skills")).sort()).toEqual(["alpha", "gamma"])
  expect(JSON.parse(apply().stdout.toString()).unchanged).toBe(true)
  f.data.hooks.definitions.tools.matcher = "mcp__(docs|other)__.*"
  f.save()
  expect(f.command("claude").stderr.toString()).toContain("T3_NATIVE_HOOK_MATCHER")
})

test("T3 Codex emits only grant overrides and leaves the native home to T3", () => {
  const f = world()
  f.data.targets.codex = { executable: "missing-codex", env: ["FIXTURE_TOKEN"] }
  f.data.profiles.dev.settings = { codex: { model_provider: "profile-provider" } }
  f.save()
  const out = f.command("codex")
  expect(out.exitCode, out.stderr.toString()).toBe(0)
  const report = JSON.parse(out.stdout.toString())
  expect(report.overrideKeys).toEqual(["mcp_servers.docs", "developer_instructions"])
  expect(report.launchArgs).toContain("authored")
  expect(report.launchArgs).not.toMatch(/fixture-provider|profile-provider|CODEX_HOME|excluded|cli_auth_credentials_store/)
  expect(f.command("codex", "--apply").stderr.toString()).toContain("T3_NATIVE_READ_ONLY")

  f.data.mcp.servers["t3-code-direct"] = { url: "https://reserved.example.invalid/mcp" }
  f.data.mcp.base.push("t3-code-direct")
  f.save()
  expect(f.command("codex").stderr.toString()).toContain("T3_NATIVE_MCP_COLLISION")
  expect(fs.existsSync(f.data.stateRoot)).toBe(false)
})
