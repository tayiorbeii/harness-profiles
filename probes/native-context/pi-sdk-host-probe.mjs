#!/usr/bin/env node
// Real-run proof for the Pi SDK-host route.
// Runs probes/native-context/pi-sdk-host.mjs (public SDK exports only) in RPC, print, JSON and
// interactive TUI (pseudo-terminal) modes on synthetic dirs, PI_OFFLINE=1, no prompt sent.
// Then a cross-process lost-update test: ordinary-session writer (installed backend on the base
// dir) holds the base auth.json lock while the host performs a public ModelRuntime.login write.
//   node probes/native-context/pi-sdk-host-probe.mjs [piPackageDir]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST = join(HERE, "pi-sdk-host.mjs");
const LOCK_PROBE = join(HERE, "auth-lock-probe.mjs");
const PKG = process.argv[2] ?? join(process.env.HOME, ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent");
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-pi-sdk-")));
const P = (...s) => join(root, ...s);
const W = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
const J = (o) => JSON.stringify(o, null, 2);
const scrub = (s) => String(s).replaceAll(root, "<tmp>");
const sha = (p) => (existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16) : null);
const markerExt = (name) => `import { writeFileSync } from "node:fs";\nexport default function () { writeFileSync(${J(P("markers", `ext-${name}`))}, "1"); }\n`;
const skill = (n) => `---\nname: ${n}\ndescription: probe skill ${n}\n---\n# ${n}\n`;
const mcpServer = (name) => ({ command: process.execPath, args: ["-e", `require("fs").writeFileSync(${J(P("markers", `mcp-${name}`))}, "1")`] });

function fixtures() {
  for (const d of ["markers", "home", "sig-canonical", "sig-alias"]) mkdirSync(P(d), { recursive: true });
  // BASE (stands in for ~/.pi/agent): identity + a deliberately noisy resource configuration.
  W(P("base/models.json"), J({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }, { id: "fake-private" }] } } }));
  W(P("base/auth.json"), J({ seed: { type: "api_key", key: "fake-seed" } }));
  W(P("base/settings.json"), J({ defaultProvider: "fakeprov", defaultModel: "fake-model", extensions: ["../decl/base-decl-ext.js"], skills: ["../decl/skills"] }));
  W(P("base/mcp.json"), J({ mcpServers: { basesrv: mcpServer("base") } }));
  W(P("base/AGENTS.md"), "BASE_AGENTS_MARKER\n");
  W(P("base/SYSTEM.md"), "BASE_SYSTEM_MARKER\n");
  W(P("base/APPEND_SYSTEM.md"), "BASE_APPEND_MARKER\n");
  W(P("base/extensions/base-auto-ext.js"), markerExt("base-auto"));
  W(P("base/skills/base-auto-skill/SKILL.md"), skill("base-auto-skill"));
  W(P("decl/base-decl-ext.js"), markerExt("base-decl"));
  W(P("decl/skills/base-decl-skill/SKILL.md"), skill("base-decl-skill"));
  W(P("base/trust.json"), J({ [P("proj")]: true }));
  // PRIVATE profile agent dir: hprof-generated settings (inherited allowlisted prefs + profile resources).
  W(P("priv/settings.json"), J({ defaultProvider: "fakeprov", defaultModel: "fake-private", extensions: ["../profile/probe-ext.js"], skills: ["../profile/skills"] }));
  W(P("profile/skills/selected-skill/SKILL.md"), skill("selected-skill"));
  W(P("profile/probe-ext.js"), `import { writeFileSync } from "node:fs";
export default function (pi) {
  writeFileSync(${J(P("markers", "ext-profile-probe"))}, "1");
  pi.on("session_start", async (_e, ctx) => { writeFileSync(${J(P("probe-systemprompt.txt"))}, ctx.getSystemPrompt()); });
}\n`);
  // Project trusted only in the BASE trust store, with project resources.
  W(P("proj/.git/HEAD"), "ref: refs/heads/main\n");
  W(P("proj/AGENTS.md"), "PROJ_AGENTS_MARKER\n");
  W(P("proj/.pi/extensions/proj-ext.js"), markerExt("proj"));
  W(P("proj/.pi/mcp.json"), J({ mcpServers: { projsrv: mcpServer("proj") } }));
  // Alias twin dir (what per-file linking would look like) for the failing lock twin.
  mkdirSync(P("alias"), { recursive: true });
  symlinkSync(P("base/auth.json"), P("alias/auth.json"));
  symlinkSync(P("base/models.json"), P("alias/models.json"));
}

const env = (extra = {}) => ({ PATH: process.env.PATH, HOME: P("home"), TMPDIR: process.env.TMPDIR, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", PI_CODING_AGENT_DIR: P("priv"), HPROF_PI_PACKAGE: PKG, ...extra });
const resetMarkers = () => { for (const f of readdirSync(P("markers"))) rmSync(P("markers", f)); rmSync(P("probe-systemprompt.txt"), { force: true }); };
const observed = () => {
  const sp = existsSync(P("probe-systemprompt.txt")) ? readFileSync(P("probe-systemprompt.txt"), "utf-8") : "";
  return { markers: readdirSync(P("markers")).sort(), systemPromptMarkers: ["BASE_AGENTS_MARKER", "BASE_SYSTEM_MARKER", "BASE_APPEND_MARKER", "PROJ_AGENTS_MARKER"].filter((m) => sp.includes(m)), systemPromptCaptured: sp.length > 0 };
};

function runHost(mode, { stdinLines = [], holdMs = 2500, timeoutMs = 30000, extraArgs = [], envExtra = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOST, "--base-agent-dir", P("base"), "--mode", mode, ...extraArgs], { cwd: P("proj"), env: env(envExtra), stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    for (const l of stdinLines) child.stdin.write(l + "\n");
    const t = setTimeout(() => child.stdin.end(), holdMs);
    const k = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code, signal) => { clearTimeout(t); clearTimeout(k); resolve({ code, signal, out, err }); });
  });
}

// Drive the real InteractiveMode TUI in a pseudo-terminal, then type /quit.
const PTY_DRIVER = `
import os, pty, sys, time, select, json
argv = json.loads(sys.argv[1]); envd = json.loads(sys.argv[2]); cwd = sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd); os.execve(argv[0], argv, envd)
buf = b""; start = time.time(); sent = False; status = None
while time.time() - start < 25:
    r, _, _ = select.select([fd], [], [], 0.1)
    if r:
        try: chunk = os.read(fd, 65536)
        except OSError: chunk = b""
        if not chunk:
            _, status = os.waitpid(pid, 0); break
        buf += chunk
        if b"\\x1b[?u" in chunk: os.write(fd, b"\\x1b[?0u")
        if b"\\x1b[c" in chunk: os.write(fd, b"\\x1b[?62;22c")
    if not sent and time.time() - start > 5:
        os.write(fd, b"/quit\\r"); sent = True
    done, st = os.waitpid(pid, os.WNOHANG)
    if done: status = st; break
if status is None:
    os.kill(pid, 9); _, status = os.waitpid(pid, 0); timedout = True
else: timedout = False
print(json.dumps({"quitSent": sent, "exitStatus": os.waitstatus_to_exitcode(status), "timedOut": timedout, "screen": buf.decode("utf-8", "replace")}))
`;
function runTui() {
  return new Promise((resolve) => {
    const argv = [process.execPath, HOST, "--base-agent-dir", P("base"), "--mode", "interactive"];
    const child = spawn("python3", ["-I", "-c", PTY_DRIVER, JSON.stringify(argv), JSON.stringify(env({ TERM: "xterm-256color", COLUMNS: "120", LINES: "40" })), P("proj")], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", () => { try { resolve(JSON.parse(out)); } catch { resolve({ driverError: scrub(err).slice(-500) }); } });
  });
}

function run(cmd, args, envd) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { env: envd, cwd: P("proj"), stdio: ["ignore", "pipe", "pipe"] });
    let o = "", e = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (e += d));
    c.on("close", (code) => resolve({ code, out: o, err: scrub(e).slice(-400) }));
  });
}
// A = ordinary-session writer on the base dir (installed backend, default path) holding the lock.
// B = host public ModelRuntime.login against `hostBase` (canonical base, or the alias twin).
async function lockRace(hostBase, sig) {
  writeFileSync(P("base/auth.json"), J({ seed: { type: "api_key", key: "fake-seed" } }));
  const a = run(process.execPath, [LOCK_PROBE, "child", PKG, "A", "default", sig], env({ PI_CODING_AGENT_DIR: P("base"), HPROF_A_WAIT_MS: "8000" }));
  const t0 = Date.now();
  while (!existsSync(join(sig, "A-locked")) && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 10));
  const b = await run(process.execPath, [HOST, "--base-agent-dir", hostBase, "--login-api-key", "openai"], env({ HPROF_FAKE_KEY: "fake-key-host" }));
  writeFileSync(join(sig, "B-done"), "1");
  const ar = await a;
  const survivors = Object.keys(JSON.parse(readFileSync(P("base/auth.json"), "utf-8"))).sort();
  return { hostAuthPath: scrub(join(hostBase, "auth.json")), hostExit: b.code, hostErr: b.err || undefined,
    ordinaryWriter: (() => { try { return JSON.parse(ar.out); } catch { return ar; } })(),
    survivors, lostUpdate: !survivors.includes("openai") || !survivors.includes("a") };
}

const files = ["base/settings.json", "base/mcp.json", "base/auth.json", "base/models.json", "base/trust.json", "base/AGENTS.md"];
try {
  fixtures();
  const before = Object.fromEntries(files.map((f) => [f, sha(P(f))]));
  const baseListBefore = new Set(readdirSync(P("base")));
  const results = {};

  resetMarkers();
  const rpc = await runHost("rpc", { stdinLines: [J({ id: "s", type: "get_state" }), J({ id: "m", type: "get_available_models" }), J({ id: "c", type: "get_commands" })].map((l) => l.replace(/\n\s*/g, "")) });
  const resp = Object.fromEntries(rpc.out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r?.type === "response").map((r) => [r.id, r.data]));
  results.rpc = {
    exit: rpc.code, model: resp.s?.model ? `${resp.s.model.provider}/${resp.s.model.id}` : null,
    sessionFileUnder: resp.s?.sessionFile ? scrub(resp.s.sessionFile).split("/").slice(0, 3).join("/") : null,
    availableModels: (resp.m?.models ?? []).map((m) => `${m.provider}/${m.id}`),
    commands: (resp.c?.commands ?? []).map((c) => `${c.source}:${c.name}`).sort(),
    ...observed(), stderrTail: scrub(rpc.err).split("\n").filter(Boolean).slice(-5),
  };
  for (const mode of ["print", "json"]) {
    resetMarkers();
    const r = await runHost(mode, { holdMs: 100 });
    results[mode] = { exit: r.code, stdoutHead: scrub(r.out).slice(0, 300), ...observed(), stderrTail: scrub(r.err).split("\n").filter(Boolean).slice(-5) };
  }
  resetMarkers();
  const tui = await runTui();
  const screen = (tui.screen ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[=>()][0-9A-Za-z]?/g, "");
  results.tui = { quitSent: tui.quitSent, exitStatus: tui.exitStatus, timedOut: tui.timedOut, driverError: tui.driverError,
    screenShowsPrivateModel: screen.includes("fake-private"), screenShowsBaseDefaultModel: /fake-model(?!-)/.test(screen),
    ...observed(), screenTail: scrub(screen).split("\n").map((l) => l.trim()).filter(Boolean).slice(-6) };

  const after = Object.fromEntries(files.map((f) => [f, sha(P(f))]));
  results.baseBytesUnchangedAcrossHostRuns = Object.fromEntries(files.map((f) => [f, before[f] === after[f]]));
  results.baseFilesCreatedByHostRuns = readdirSync(P("base")).filter((f) => !baseListBefore.has(f));
  results.privateAgentDirFiles = (() => { const o = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : o.push(relative(P("priv"), p).replace(/sessions\/.*$/, "sessions/<session>.jsonl")); } }; walk(P("priv")); return [...new Set(o)].sort(); })();

  results.lock_canonical_hostVsOrdinary = await lockRace(P("base"), P("sig-canonical"));
  results.lock_aliasTwin_hostVsOrdinary = await lockRace(P("alias"), P("sig-alias"));

  process.stdout.write(J({
    kind: "real public-SDK host (pi-sdk-host.mjs) running Pi InteractiveMode/runRpcMode/runPrintMode; synthetic dirs; PI_OFFLINE=1; no prompt sent",
    nativePi: JSON.parse(readFileSync(join(PKG, "package.json"), "utf-8")).version, platform: process.platform, node: process.version,
    results,
  }) + "\n");
} finally {
  if (!process.env.HPROF_KEEP) rmSync(root, { recursive: true, force: true }); else console.error("kept", root);
}
