#!/usr/bin/env node
// Phase 7 research probe (no product code): which MCP servers does the installed Codex CLI start
// under each flag/overlay combination? Disposable HOME/CODEX_HOME, synthetic config.toml, marker
// stdio fixtures. The model provider is a synthetic custom provider on a closed localhost port with a
// fake env key, so no sign-in and no real model request; each run is killed after a bounded wait.
//
// usage: node probes/mcp/codex-mcp-probe.mjs [codexBinary]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(here, "../../test/fixtures/mcp/fixture-server.mjs");
const CODEX = process.argv[2] ?? "codex";
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-codex-mcp-")));
const P = (...s) => join(root, ...s);
const W = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, v); };
const marker = P("markers.jsonl");
const q = (s) => JSON.stringify(s); // TOML basic strings accept JSON string escapes for these paths
const tomlServer = (label) => `command = ${q(process.execPath)}\nargs = [${[fixture, "stdio", marker, label].map(q).join(", ")}]\n`;
const inline = (label) => `{command=${q(process.execPath)}, args=[${[fixture, "stdio", marker, label].map(q).join(",")}]}`;
const home = P("home"), codexHome = P("codex-home"), project = P("project");

const provider = `model = "fake-model"
model_provider = "fakeprov"
[model_providers.fakeprov]
name = "fake"
base_url = "http://127.0.0.1:9/v1"
env_key = "HPROF_FAKE_KEY"
wire_api = "responses"
`;
W(join(codexHome, "config.toml"), `${provider}
[projects.${q(project)}]
trust_level = "trusted"

[mcp_servers.userleak]
${tomlServer("userleak")}`);
W(join(codexHome, "work.config.toml"), `[mcp_servers.profileleak]\n${tomlServer("profileleak")}`);
W(join(project, ".codex", "config.toml"), `[mcp_servers.projectleak]\n${tomlServer("projectleak")}`);
W(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");

const providerOverlay = [
  "-c", 'model="fake-model"', "-c", 'model_provider="fakeprov"',
  "-c", `model_providers.fakeprov={name="fake", base_url="http://127.0.0.1:9/v1", env_key="HPROF_FAKE_KEY", wire_api="responses"}`,
];
const selected = ["-c", `mcp_servers.selected=${inline("selected")}`];
const scenarios = {
  "baseline": [],
  "-c mcp_servers.selected": [...selected],
  "-p work (profile v2)": ["-p", "work"],
  "--ignore-user-config + provider overlay": ["--ignore-user-config", ...providerOverlay],
  "--ignore-user-config + provider + selected": ["--ignore-user-config", ...providerOverlay, ...selected],
  "-c mcp_servers.userleak.enabled=false + selected": ["-c", "mcp_servers.userleak.enabled=false", ...selected],
  "-c mcp_servers={} + selected": ["-c", "mcp_servers={}", ...selected],
  "--ignore-user-config + provider + mcp_servers={}": ["--ignore-user-config", ...providerOverlay, "-c", "mcp_servers={}"],
};

const run = (args) => new Promise((done) => {
  rmSync(marker, { force: true });
  const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome, HPROF_FAKE_KEY: "fake-not-a-key", RUST_LOG: "error" };
  const child = spawn(CODEX, ["exec", "--json", "--ephemeral", "--skip-git-repo-check", ...args, "probe"], { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (err += c));
  const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
  child.on("exit", (code) => {
    clearTimeout(timer);
    const markers = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    const events = out.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    done({
      exit: code,
      spawned: [...new Set(markers.map((m) => m.label))].sort(),
      eventTypes: [...new Set(events.map((e) => e.type))],
      mcpEvents: events.filter((e) => JSON.stringify(e).includes("mcp")).map((e) => JSON.stringify(e).replaceAll(root, "<tmp>").slice(0, 300)),
      stderrTail: err.replaceAll(root, "<tmp>").slice(-400),
    });
  });
});
const listJson = (args) => new Promise((done) => {
  const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome };
  const child = spawn(CODEX, ["mcp", "list", "--json", ...args], { cwd: project, env });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.on("exit", () => { try { done(JSON.parse(out).map((s) => s.name)); } catch { done(out.replaceAll(root, "<tmp>").slice(0, 300)); } });
});

const version = await new Promise((r) => { let v = ""; const c = spawn(CODEX, ["--version"]); c.stdout.on("data", (d) => (v += d)); c.on("exit", () => r(v.trim())); });
const results = { codex: version, mcpList: { plain: await listJson([]), withSelected: await listJson(selected) }, scenarios: {} };
for (const [name, args] of Object.entries(scenarios)) results.scenarios[name] = await run(args);
console.log(JSON.stringify(results, null, 2));
if (!process.argv.includes("--keep")) rmSync(root, { recursive: true, force: true });
