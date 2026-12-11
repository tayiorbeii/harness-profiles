#!/usr/bin/env node
// Phase 7 research probe (no product code): which MCP servers does the installed Claude Code start
// under each flag combination? Disposable HOME/CLAUDE_CONFIG_DIR, synthetic config, marker-file stdio
// fixtures. Auth is a fake ANTHROPIC_API_KEY with ANTHROPIC_BASE_URL on a closed localhost port, so
// no sign-in, no keychain credential and no real model request; the process is killed once the
// stream-json `system/init` event (which lists MCP servers/tools) has been read.
//
// usage: node probes/mcp/claude-mcp-probe.mjs [claudeBinary]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(here, "../../test/fixtures/mcp/fixture-server.mjs");
const CLAUDE = process.argv[2] ?? "claude";
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-claude-mcp-")));
const P = (...s) => join(root, ...s);
const W = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 2)); };
const marker = P("markers.jsonl");
const stdio = (label) => ({ type: "stdio", command: process.execPath, args: [fixture, "stdio", marker, label] });
const home = P("home"), config = P("claude-config"), project = P("project");

// User scope (CLAUDE_CONFIG_DIR/.claude.json), local scope (projects[cwd]), project scope (.mcp.json, pre-approved).
W(join(config, ".claude.json"), {
  hasCompletedOnboarding: true,
  mcpServers: { userleak: stdio("userleak") },
  projects: { [project]: { mcpServers: { localleak: stdio("localleak") }, hasTrustDialogAccepted: true, enabledMcpjsonServers: ["projectleak"] } },
});
W(join(config, "settings.json"), {});
W(join(project, ".mcp.json"), { mcpServers: { projectleak: stdio("projectleak") } });
W(join(project, ".claude", "settings.json"), { enableAllProjectMcpServers: true });
// A plugin that bundles an MCP server (loaded with --plugin-dir).
W(P("plugin", ".claude-plugin", "plugin.json"), { name: "hprof-probe-plugin", version: "0.0.0", description: "probe" });
W(P("plugin", ".mcp.json"), { mcpServers: { pluginleak: stdio("pluginleak") } });
// The curated selection.
W(P("selected.json"), { mcpServers: { selected: stdio("selected") } });
W(P("empty.json"), { mcpServers: {} });

const sel = `--mcp-config=${P("selected.json")}`;
const scenarios = {
  "baseline (no MCP flags)": [],
  "--plugin-dir only (control: plugin MCP loads)": ["--plugin-dir", P("plugin")],
  "variadic --mcp-config <file> then prompt": ["--mcp-config", P("selected.json")],
  "--mcp-config=<file>": [sel],
  "--mcp-config=<file> --strict-mcp-config": [sel, "--strict-mcp-config"],
  "strict + --plugin-dir": [sel, "--strict-mcp-config", "--plugin-dir", P("plugin")],
  "strict + empty config": [`--mcp-config=${P("empty.json")}`, "--strict-mcp-config"],
  "--strict-mcp-config alone": ["--strict-mcp-config"],
  "--bare + --mcp-config=<file>": ["--bare", sel],
  "--bare + strict + --plugin-dir": ["--bare", sel, "--strict-mcp-config", "--plugin-dir", P("plugin")],
  "--setting-sources '' + --mcp-config=<file>": ["--setting-sources", "", sel],
  "inline JSON strict": [`--mcp-config=${JSON.stringify({ mcpServers: { inline: stdio("inline") } })}`, "--strict-mcp-config"],
};

const run = (args) => new Promise((done) => {
  rmSync(marker, { force: true });
  const env = {
    PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: config,
    ANTHROPIC_API_KEY: "sk-ant-fake-hprof-probe", ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1",
  };
  const child = spawn(CLAUDE, ["-p", "--output-format", "stream-json", "--verbose", ...args, "probe"], { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "", init;
  const finish = () => { clearTimeout(timer); child.kill("SIGKILL"); };
  const timer = setTimeout(finish, 20000);
  child.stdout.on("data", (c) => {
    out += c;
    for (const line of out.split("\n")) {
      try { const e = JSON.parse(line); if (e.type === "system" && e.subtype === "init") { init = e; setTimeout(finish, 1500); } } catch {}
    }
  });
  child.stderr.on("data", (c) => (err += c));
  child.on("exit", () => {
    const markers = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    done({
      initMcpServers: init?.mcp_servers ?? null,
      initMcpTools: (init?.tools ?? []).filter((t) => t.startsWith("mcp__")),
      spawned: [...new Set(markers.map((m) => m.label))].sort(),
      stderrTail: err.replaceAll(root, "<tmp>").slice(-300),
    });
  });
});

const version = await new Promise((r) => { let v = ""; const c = spawn(CLAUDE, ["--version"]); c.stdout.on("data", (d) => (v += d)); c.on("exit", () => r(v.trim())); });
const results = { claude: version, binary: CLAUDE, scenarios: {} };
for (const [name, args] of Object.entries(scenarios)) results.scenarios[name] = await run(args);
console.log(JSON.stringify(results, null, 2));
rmSync(root, { recursive: true, force: true });
