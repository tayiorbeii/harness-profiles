#!/usr/bin/env node
// Claude Code plugin-directory layout probe.
// Question: can hprof point --plugin-dir at the replaceable generation (skills/<id> = symlinks to
// canonical bundles) with and without `.claude-plugin/plugin.json`, and is a generation-root
// settings.json applied as plugin settings? Disposable dirs, fake key, local 400 capture endpoint,
// fake `security` CLI (real Keychain never queried), no real request.
//   node probes/native-context/claude-plugin-layout-probe.mjs [claudeBinary...]
import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const BINARIES = process.argv.slice(2).length ? process.argv.slice(2) : [join(process.env.HOME, ".local/share/claude/versions/2.1.333")]
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-claude-plugin-")))
const P = (...s) => join(root, ...s)
const W = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s) }

W(P("fakebin/security"), "#!/bin/sh\nexit 44\n"); chmodSync(P("fakebin/security"), 0o755)
W(P("home/.claude.json"), JSON.stringify({ hasCompletedOnboarding: true }))
W(P("proj/.git/HEAD"), "ref: refs/heads/main\n")
W(P("canonical/alpha/SKILL.md"), "---\nname: alpha\ndescription: ALPHA_SKILL_MARKER skill\n---\n# alpha\n")
W(P("gen-settings.json"), JSON.stringify({ model: "explicit-settings-model" }))
for (const [name, manifest] of [["bare", false], ["manifest", true]]) {
  mkdirSync(P(name, "skills"), { recursive: true })
  symlinkSync(P("canonical/alpha"), P(name, "skills", "alpha"))
  W(P(name, "settings.json"), JSON.stringify({ model: "plugin-root-settings-model" }))
  if (manifest) W(P(name, ".claude-plugin/plugin.json"), JSON.stringify({ name: "hprof-dev", version: "0.0.0", description: "hprof selected skills" }))
}

const captured = []
const server = createServer((req, res) => {
  let body = ""; req.on("data", (d) => (body += d))
  req.on("end", () => { try { captured.push(JSON.parse(body)) } catch {} res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "probe" } })) })
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))

const run = (bin, pluginDir) => new Promise((resolve) => {
  captured.length = 0
  const child = spawn(bin, ["-p", "probe", "--output-format", "stream-json", "--verbose", "--setting-sources", "", "--settings", P("gen-settings.json"), "--plugin-dir", pluginDir, "--strict-mcp-config"], {
    cwd: P("proj"),
    env: { PATH: `${P("fakebin")}:${process.env.PATH}`, HOME: P("home"), TMPDIR: process.env.TMPDIR, ANTHROPIC_API_KEY: "sk-ant-fake-probe", ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let out = "", err = ""
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d))
  const kill = setTimeout(() => child.kill("SIGKILL"), 60000)
  child.on("close", (code) => {
    clearTimeout(kill)
    const init = out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).find((e) => e?.type === "system" && e.subtype === "init") ?? {}
    const req = captured.find((c) => c.messages)
    resolve({
      layout: pluginDir.replaceAll(root, "<tmp>"), exit: code,
      skills: (init.skills ?? []).filter((s) => s.includes("alpha")),
      plugins: (init.plugins ?? []).map((p) => p.name ?? p).filter((n) => !n.startsWith("cc-plugin-")),
      requestModel: req?.model ?? null,
      skillTextInRequest: req ? JSON.stringify(req).includes("ALPHA_SKILL_MARKER") : null,
      stderrTail: err.split("\n").filter(Boolean).slice(-2).map((l) => l.replaceAll(root, "<tmp>").slice(0, 240)),
    })
  })
})

try {
  const versions = {}
  for (const bin of BINARIES) {
    const v = await new Promise((r) => { const c = spawn(bin, ["--version"], { env: { PATH: process.env.PATH, HOME: P("home") } }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("close", () => r(o.trim())) })
    versions[v] = [await run(bin, P("bare")), await run(bin, P("manifest"))]
  }
  process.stdout.write(JSON.stringify({ kind: "Claude --plugin-dir generation layout probe", platform: process.platform, versions }, null, 2) + "\n")
} finally {
  server.close()
  rmSync(root, { recursive: true, force: true })
}
