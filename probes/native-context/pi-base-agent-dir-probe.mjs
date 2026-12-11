#!/usr/bin/env node
// Real Pi 1.4.0 base-agent-directory probe.
// Synthetic base agent dir + project + HOME in a temp dir. PI_OFFLINE=1, RPC mode, no `prompt`
// command is ever sent, so no model request happens. Never touches the real ~/.pi/agent.
//   node probes/native-context/pi-base-agent-dir-probe.mjs [piPackageDir]
import { spawn } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const PKG = process.argv[2] ?? join(process.env.HOME, ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent");
const CLI = join(PKG, "dist/bundle/cli.js");
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-pi-base-")));
const P = (...s) => join(root, ...s);
const W = (p, s) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s); };
const J = (o) => JSON.stringify(o, null, 2);

// Extension that only records it was loaded (marker file); no network, no processes.
const markerExt = (name) => `import { writeFileSync } from "node:fs";
export default function (pi) { writeFileSync(${J(P("markers", `ext-${name}`))}, "1"); }\n`;
const skill = (name) => `---\nname: ${name}\ndescription: probe skill ${name}\n---\n# ${name}\n`;
const theme = (name) => { const t = JSON.parse(readFileSync(join(PKG, "dist/modes/interactive/theme/dark.json"), "utf-8")); t.name = name; return J(t); };
const mcpServer = (name) => ({ command: process.execPath, args: ["-e", `require("fs").writeFileSync(${J(P("markers", `mcp-${name}`))}, "1")`] });

function fixtures() {
  mkdirSync(P("markers"), { recursive: true });
  mkdirSync(P("home"), { recursive: true });
  // ---- base agent dir (stands in for the user's ~/.pi/agent) ----
  W(P("base/settings.json"), J({
    defaultProvider: "fakeprov", defaultModel: "fake-model", defaultThinkingLevel: "low",
    packages: ["../pkgs/basepkg"],
    extensions: ["../decl/base-decl-ext.js"],
    skills: ["../decl/skills"],
    prompts: ["../decl/prompts"],
    themes: ["../decl/themes"],
    quietStartup: true,
  }));
  W(P("base/models.json"), J({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }, { id: "fake-override" }] } } }));
  W(P("base/auth.json"), "{}");
  W(P("base/mcp.json"), J({ mcpServers: { basesrv: mcpServer("base") } }));
  W(P("base/AGENTS.md"), "BASE_AGENTS_MARKER\n");
  W(P("base/SYSTEM.md"), "BASE_SYSTEM_MARKER\n");
  W(P("base/APPEND_SYSTEM.md"), "BASE_APPEND_MARKER\n");
  W(P("base/extensions/base-auto-ext.js"), markerExt("base-auto"));
  W(P("base/skills/base-auto-skill/SKILL.md"), skill("base-auto-skill"));
  W(P("base/prompts/base-auto-prompt.md"), "---\ndescription: base auto prompt\n---\nhi\n");
  W(P("base/themes/base-auto-theme.json"), theme("base-auto-theme"));
  W(P("decl/base-decl-ext.js"), markerExt("base-decl"));
  W(P("decl/skills/base-decl-skill/SKILL.md"), skill("base-decl-skill"));
  W(P("decl/prompts/base-decl-prompt.md"), "---\ndescription: base decl prompt\n---\nhi\n");
  W(P("decl/themes/base-decl-theme.json"), theme("base-decl-theme"));
  W(P("pkgs/basepkg/package.json"), J({ name: "basepkg", version: "1.0.0", pi: { extensions: ["./ext.js"], skills: ["./skills"] } }));
  W(P("pkgs/basepkg/ext.js"), markerExt("base-pkg"));
  W(P("pkgs/basepkg/skills/base-pkg-skill/SKILL.md"), skill("base-pkg-skill"));
  // ~/.agents/skills under the synthetic HOME
  W(P("home/.agents/skills/home-agents-skill/SKILL.md"), skill("home-agents-skill"));
  // ---- project (cwd), trusted in the BASE trust store ----
  W(P("proj/.git/HEAD"), "ref: refs/heads/main\n");
  W(P("proj/AGENTS.md"), "PROJ_AGENTS_MARKER\n");
  W(P("proj/.pi/APPEND_SYSTEM.md"), "PROJ_APPEND_MARKER\n");
  W(P("proj/.pi/settings.json"), J({ defaultThinkingLevel: "high" }));
  W(P("proj/.pi/extensions/proj-ext.js"), markerExt("proj"));
  W(P("proj/.pi/skills/proj-skill/SKILL.md"), skill("proj-skill"));
  W(P("proj/.pi/mcp.json"), J({ mcpServers: { projsrv: mcpServer("proj") } }));
  W(P("base/trust.json"), J({ [P("proj")]: true }));
  // ---- profile-owned ----
  W(P("profile/ext/probe-ext.js"), `import { writeFileSync } from "node:fs";
export default function (pi) {
  writeFileSync(${J(P("markers", "ext-profile-probe"))}, "1");
  pi.on("session_start", async (_e, ctx) => {
    let themes = null; try { themes = ctx.ui.getAllThemes().map((t) => t.name ?? t); } catch (e) { themes = "unavailable:" + e.message; }
    writeFileSync(process.env.HPROF_PROBE_OUT, JSON.stringify({ systemPrompt: ctx.getSystemPrompt(), themes, tools: pi.getAllTools().map((t) => t.name) }));
  });
}\n`);
  W(P("profile/skills/selected-skill/SKILL.md"), skill("selected-skill"));
  W(P("profile/empty.md"), "");
}

function rpc(name, args, { timeoutMs = 20000 } = {}) {
  for (const f of readdirSync(P("markers"))) rmSync(P("markers", f));
  const out = P(`probe-${name}.json`);
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: P("home"), PI_CODING_AGENT_DIR: P("base"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", HPROF_PROBE_OUT: out, TMPDIR: process.env.TMPDIR };
    const child = spawn(process.execPath, [CLI, "--mode", "rpc", ...args], { cwd: P("proj"), env, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "", err = ""; const responses = {};
    const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        try { const r = JSON.parse(line); if (r.type === "response" && r.id) responses[r.id] = r; } catch {}
      }
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    send({ id: "state", type: "get_state" });
    send({ id: "commands", type: "get_commands" });
    const poll = setInterval(() => {
      if (responses.state && responses.commands) {
        clearInterval(poll);
        setTimeout(() => child.stdin.end(), 2500); // let background MCP connects start
      }
    }, 50);
    child.on("close", (code, signal) => {
      clearTimeout(timer); clearInterval(poll);
      const probe = existsSync(out) ? JSON.parse(readFileSync(out, "utf-8")) : null;
      const sp = probe?.systemPrompt ?? "";
      const st = responses.state?.data ?? {};
      resolve({
        args: args.map((a) => (a.startsWith(root) ? `<tmp>/${relative(root, a)}` : a)),
        exit: { code, signal },
        model: st.model ? `${st.model.provider}/${st.model.id}` : null,
        thinkingLevel: st.thinkingLevel ?? null,
        sessionFileUnder: st.sessionFile ? (st.sessionFile.startsWith(P("profile")) ? "profile" : st.sessionFile.startsWith(P("base")) ? "base" : "other") : null,
        commands: (responses.commands?.data?.commands ?? []).map((c) => `${c.source}:${c.name}`).sort(),
        markers: readdirSync(P("markers")).sort(),
        systemPromptMarkers: ["BASE_AGENTS_MARKER", "BASE_SYSTEM_MARKER", "BASE_APPEND_MARKER", "PROJ_AGENTS_MARKER", "PROJ_APPEND_MARKER"].filter((m) => sp.includes(m)),
        themes: Array.isArray(probe?.themes) ? probe.themes.filter((t) => String(t).includes("base")) : probe?.themes ?? null,
        stderrTail: err.split("\n").filter(Boolean).slice(-6).map((l) => l.replaceAll(root, "<tmp>")),
      });
    });
  });
}

function listFiles(dir) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : out.push(relative(root, p)); } };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

const probeExt = () => P("profile/ext/probe-ext.js");
const curated = (extra = []) => [
  "--session-dir", P("profile/sessions"),
  "--no-extensions", "-e", probeExt(),
  "--no-skills", "--skill", P("profile/skills/selected-skill"),
  "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-mcp", "--no-approve",
  ...extra,
];

try {
  fixtures();
  const baseBefore = new Set(listFiles(P("base")));
  const results = {};
  // R0 positive control: ordinary session on the base dir (only the probe extension added).
  results.r0_ordinary = await rpc("r0", ["--session-dir", P("ordinary-sessions"), "-e", probeExt()]);
  // R1 curated flags (no prompt overrides)
  results.r1_curated = await rpc("r1", curated());
  // R2 curated + neutralize base SYSTEM.md / APPEND_SYSTEM.md with profile-owned inputs
  results.r2_curated_prompts = await rpc("r2", curated(["--system-prompt", P("profile/empty.md"), "--append-system-prompt", P("profile/empty.md")]));
  // R3 curated + explicit model/thinking overrides
  results.r3_overrides = await rpc("r3", curated(["--provider", "fakeprov", "--model", "fake-override", "--thinking", "medium"]));
  const baseAfter = listFiles(P("base"));
  const report = {
    kind: "real pi CLI (dist/bundle/cli.js) in RPC mode; synthetic base agent dir/HOME/project; PI_OFFLINE=1; no prompt sent",
    nativePi: JSON.parse(readFileSync(join(PKG, "package.json"), "utf-8")).version,
    platform: process.platform, node: process.version,
    results,
    baseAgentDirFilesCreatedByRuns: baseAfter.filter((f) => !baseBefore.has(f)),
    profileFiles: listFiles(P("profile")).filter((f) => !f.startsWith("profile/ext") && !f.startsWith("profile/skills") && f !== "profile/empty.md"),
    settingsUnchanged: readFileSync(P("base/settings.json"), "utf-8").includes('"defaultThinkingLevel": "low"'),
  };
  process.stdout.write(J(report) + "\n");
} finally {
  if (!process.env.HPROF_KEEP) rmSync(root, { recursive: true, force: true });
  else console.error("kept", root);
}
