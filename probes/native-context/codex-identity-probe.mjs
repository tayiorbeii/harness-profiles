#!/usr/bin/env node
// Codex shared-identity and curation probe.
// Disposable HOME / base CODEX_HOME / private CODEX_HOME / project. The base auth.json is a
// synthetic API-key document (default `file` store) and is never logged in via Codex. A custom
// provider with requires_openai_auth=true points at a local capture endpoint that records whether
// the Authorization header carried the base fake key, the model and instruction markers, then
// answers 400. No keyring mode is exercised (it would touch the real OS credential store).
//   node probes/native-context/codex-identity-probe.mjs [codexBinary]
import { spawn } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const BIN = process.argv[2] ?? join(process.env.HOME, ".bun/bin/codex")
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-codex-id-")))
const P = (...s) => join(root, ...s)
const W = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s) }
const FAKE_KEY = "sk-proj-fakeHprofProbeKey000000000000"
const skill = (name, marker) => `---\nname: ${name}\ndescription: ${marker} skill ${name}\n---\n# ${name}\n`
const MARKERS = ["BASE_AGENTS_MARKER", "PROJ_AGENTS_MARKER", "HOME_SKILL_MARKER", "BASE_HOME_SKILL_MARKER", "PROJ_SKILL_MARKER", "PROFILE_INSTRUCTIONS_MARKER"]

const captured = []
const server = createServer((req, res) => {
  let body = ""
  req.on("data", (d) => (body += d))
  req.on("end", () => {
    let json = null
    try { json = JSON.parse(body) } catch {}
    captured.push({ url: req.url, authorization: req.headers.authorization ?? null, body: json })
    res.writeHead(400, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: "hprof probe endpoint", type: "invalid_request_error", code: "probe" } }))
  })
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const port = server.address().port
const provider = `{ name = "capture", base_url = "http://127.0.0.1:${port}/v1", wire_api = "responses", requires_openai_auth = true }`

function fixtures() {
  W(P("base/auth.json"), JSON.stringify({ OPENAI_API_KEY: FAKE_KEY }, null, 2))
  W(P("base/config.toml"), [
    `model = "base-model-marker"`, `model_provider = "capture"`,
    `[model_providers.capture]`, `name = "capture"`, `base_url = "http://127.0.0.1:${port}/v1"`, `wire_api = "responses"`, `requires_openai_auth = true`,
    `[projects.${JSON.stringify(P("proj"))}]`, `trust_level = "trusted"`, ""].join("\n"))
  W(P("base/AGENTS.md"), "BASE_AGENTS_MARKER\n")
  W(P("base/skills/basehomeskill/SKILL.md"), skill("basehomeskill", "BASE_HOME_SKILL_MARKER"))
  W(P("home/.agents/skills/homeskill/SKILL.md"), skill("homeskill", "HOME_SKILL_MARKER"))
  W(P("proj/.git/HEAD"), "ref: refs/heads/main\n")
  W(P("proj/AGENTS.md"), "PROJ_AGENTS_MARKER\n")
  W(P("proj/.agents/skills/projskill/SKILL.md"), skill("projskill", "PROJ_SKILL_MARKER"))
  // Private profile home: generated config + per-file auth.json link to the base.
  W(P("private/config.toml"), [
    `model = "profile-model-marker"`, `model_provider = "capture"`, `cli_auth_credentials_store = "file"`,
    `developer_instructions = "PROFILE_INSTRUCTIONS_MARKER"`,
    `[model_providers.capture]`, `name = "capture"`, `base_url = "http://127.0.0.1:${port}/v1"`, `wire_api = "responses"`, `requires_openai_auth = true`, ""].join("\n"))
  symlinkSync(P("base/auth.json"), P("private/auth.json"))
  mkdirSync(P("private-noauth"), { recursive: true })
  writeFileSync(P("private-noauth/config.toml"), readFileSync(P("private/config.toml")))
}

function run(name, codexHome, args) {
  captured.length = 0
  return new Promise((resolve) => {
    const child = spawn(BIN, args, {
      cwd: P("proj"),
      env: { PATH: process.env.PATH, HOME: P("home"), TMPDIR: process.env.TMPDIR, CODEX_HOME: codexHome, RUST_LOG: "error" },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = "", err = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (err += d))
    const kill = setTimeout(() => child.kill("SIGKILL"), 60000)
    child.on("close", (code, signal) => {
      clearTimeout(kill)
      const req = captured.find((c) => c.body)
      const text = req ? JSON.stringify(req.body) : ""
      resolve({
        name, codexHome: codexHome.replaceAll(root, "<tmp>"), args: args.map((a) => a.replaceAll(root, "<tmp>").replace(/127\.0\.0\.1:\d+/, "127.0.0.1:<port>")),
        exit: { code, signal }, requests: captured.length,
        authorization: req ? (req.authorization === `Bearer ${FAKE_KEY}` ? "base fake key" : req.authorization ? "other" : "none") : null,
        model: req?.body?.model ?? null,
        markers: MARKERS.filter((m) => text.includes(m)),
        stdoutHead: out.replaceAll(root, "<tmp>").slice(0, 200),
        stderrTail: err.split("\n").filter(Boolean).slice(-3).map((l) => l.replaceAll(root, "<tmp>").slice(0, 240)),
      })
    })
  })
}

try {
  fixtures()
  const baseAuthBefore = readFileSync(P("base/auth.json"), "utf-8")
  const exec = ["exec", "--skip-git-repo-check", "--ephemeral", "probe"]
  const results = []
  results.push(await run("ordinary: CODEX_HOME=base", P("base"), exec))
  results.push(await run("private CODEX_HOME + auth.json symlink to base + generated config", P("private"), exec))
  results.push(await run("private CODEX_HOME without auth.json", P("private-noauth"), exec))
  results.push(await run("exec --ignore-user-config, CODEX_HOME=base, provider/model overlays", P("base"),
    ["exec", "--ignore-user-config", "--skip-git-repo-check", "--ephemeral", "-c", `model_providers.capture=${provider}`, "-c", `model_provider="capture"`, "-c", `model="overlay-model-marker"`, "probe"]))
  results.push(await run("login status via private symlink", P("private"), ["login", "status"]))
  results.push(await run("login status, private without auth", P("private-noauth"), ["login", "status"]))
  const version = await new Promise((r) => { const c = spawn(BIN, ["--version"], { env: { PATH: process.env.PATH, HOME: P("home"), CODEX_HOME: P("base") } }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("close", () => r(o.trim())) })
  process.stdout.write(JSON.stringify({
    kind: "Codex identity/curation probe; disposable dirs; synthetic API-key auth.json (file store); local 400 capture endpoint",
    version, platform: process.platform, results,
    after: {
      baseAuthUnchanged: readFileSync(P("base/auth.json"), "utf-8") === baseAuthBefore,
      privateAuthStillSymlink: lstatSync(P("private/auth.json")).isSymbolicLink(),
      privateHomeFiles: readdirSync(P("private")).sort(),
      baseHomeFiles: readdirSync(P("base")).sort(),
    },
  }, null, 2) + "\n")
} finally {
  server.close()
  if (!process.env.HPROF_KEEP) rmSync(root, { recursive: true, force: true }); else console.error("kept", root)
}
