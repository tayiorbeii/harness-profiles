#!/usr/bin/env node
// Stage A probe for the coordinator's `shared` route: PI_CODING_AGENT_DIR = canonical BASE agent dir
// (with its own mcp.json/mcp-auth.json that must not leak servers), plus a generated extension that
// calls the public createMcpExtension({ loadConfig }) with ONLY the selected servers.
// Real Pi 1.4.0 RPC session; no model request; synthetic HOME/base/project; localhost fixtures only.
//
// usage: node probes/mcp/pi-mcp-ext-probe.mjs [shared|isolated|empty] [--keep]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(here, "../../test/fixtures/mcp/fixture-server.mjs");
const PI_RELEASE = join(process.env.HOME, ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent");
const PI_CLI = join(PI_RELEASE, "dist/bundle/cli.js");
const mode = process.argv[2] ?? "shared";
const keep = process.argv.includes("--keep");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const root = mkdtempSync(join(tmpdir(), `hprof-mcp-ext-${mode}-`));
const home = join(root, "home");
const base = join(root, "base-agent");
const privateDir = join(root, "profile-private");
const project = join(root, "project");
const marker = join(root, "markers.jsonl");
for (const d of [home, base, privateDir, join(project, ".pi")]) mkdirSync(d, { recursive: true });

// Two localhost streamable-HTTP fixtures: one selected, one only present in base config/auth.
const httpServers = {};
for (const label of ["sel-http", "unsel-http"]) {
	const portFile = join(root, `${label}.port`);
	const proc = spawn(process.execPath, [fixture, "http", marker, label, portFile], { stdio: "ignore" });
	while (!existsSync(portFile) || !readFileSync(portFile, "utf8")) await sleep(25);
	httpServers[label] = { proc, url: `http://127.0.0.1:${readFileSync(portFile, "utf8")}/mcp` };
}
const stdio = (label, ...tools) => ({ command: process.execPath, args: [fixture, "stdio", marker, label, ...tools] });

// Canonical base: ordinary-session MCP config + OAuth store (synthetic tokens).
writeFileSync(
	join(base, "mcp.json"),
	JSON.stringify({ mcpServers: { baseleak: stdio("baseleak"), alpha: stdio("alpha-base-collision"), "unsel-http": { url: httpServers["unsel-http"].url } } }),
);
const authStore = (dir, tag) =>
	writeFileSync(
		join(dir, "mcp-auth.json"),
		JSON.stringify({
			[`mcp__sel_http|${String(new URL(httpServers["sel-http"].url))}`]: { tokens: { access_token: `synthetic-${tag}-sel`, token_type: "Bearer" } },
			[`mcp__unsel_http|${String(new URL(httpServers["unsel-http"].url))}`]: { tokens: { access_token: `synthetic-${tag}-unsel`, token_type: "Bearer" } },
		}),
	);
authStore(base, "base");
if (mode === "isolated") authStore(privateDir, "private");
writeFileSync(join(project, ".pi", "mcp.json"), JSON.stringify({ mcpServers: { projectleak: stdio("projectleak"), alpha: stdio("alpha-project-collision"), "sel-http": { enabled: false } } }));
const digest = (f) => (existsSync(f) ? createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 16) : null);
const watched = ["mcp.json", "mcp-auth.json"].map((f) => join(base, f));
const before = watched.map(digest);

// Generated hprof extension: literal selected servers, public API only.
const selectedServers =
	mode === "empty"
		? []
		: [
				{ name: "alpha", config: { ...stdio("alpha", "echo", "secret_op"), exposure: "direct", toolExposure: { secret_op: "hidden" } } },
				{ name: "sel-http", config: { url: httpServers["sel-http"].url, exposure: "direct" } },
			];
const generated = join(privateDir, "hprof-mcp.mjs");
writeFileSync(
	generated,
	`import { createMcpExtension } from "@earendil-works/pi-coding-agent";
const servers = ${JSON.stringify(selectedServers.map((s) => ({ ...s, source: "hprof:probe-profile", scope: "global" })), null, 2)};
export default createMcpExtension({
  loadConfig: () => ({ servers: structuredClone(servers), errors: [] }),
  updateConfig: () => { throw new Error("MCP selection is managed by hprof; edit the profile manifest"); },
});
`,
);
const inspector = join(root, "inspector-ext.mjs");
writeFileSync(
	inspector,
	`export default function (pi) { pi.registerCommand("hprof-tools", { description: "probe", handler: async (_a, ctx) => ctx.ui.notify("TOOLS " + JSON.stringify({ active: pi.getActiveTools().filter((n) => n.startsWith("mcp__") || n === "codemode"), all: pi.getAllTools().map((t) => t.name).filter((n) => n.startsWith("mcp__") || n === "codemode") }), "info") }); }\n`,
);

const agentDir = mode === "isolated" ? privateDir : base;
const args = [
	"--mode", "rpc", "--no-session", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files",
	"--no-extensions", "--no-mcp", process.argv.includes("--approve") ? "--approve" : "--no-approve", "-e", generated, "-e", inspector,
];
const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
const child = spawn(process.execPath, [PI_CLI, ...args], { cwd: project, env, stdio: ["pipe", "pipe", "pipe"] });
const events = [];
let stderr = "";
let buf = "";
child.stderr.on("data", (c) => (stderr += c));
child.stdout.on("data", (c) => {
	buf += c;
	for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
		const line = buf.slice(0, i).trim();
		buf = buf.slice(i + 1);
		if (line) events.push(JSON.parse(line));
	}
});
const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
const waitFor = async (pred, ms = 15000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
		const hit = events.find(pred);
		if (hit) return hit;
	}
};
send({ id: "cmds", type: "get_commands" });
const cmds = await waitFor((e) => e.type === "response" && e.id === "cmds");
await sleep(1500);
send({ id: "status", type: "prompt", message: "/mcp" });
await waitFor((e) => e.type === "response" && e.id === "status", 5000);
await sleep(300);
send({ id: "tools", type: "prompt", message: "/hprof-tools" });
await waitFor((e) => e.type === "response" && e.id === "tools", 5000);
await sleep(300);
child.stdin.end();
child.kill("SIGTERM");
await new Promise((r) => child.once("exit", r));
for (const { proc } of Object.values(httpServers)) proc.kill("SIGTERM");

const markers = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const result = {
	mode,
	piVersion: JSON.parse(readFileSync(join(PI_RELEASE, "package.json"), "utf8")).version,
	agentDir: mode === "isolated" ? "profile-private" : "base",
	commands: cmds?.data?.commands?.map((c) => `${c.name}@${c.sourceInfo?.path?.startsWith(root) ? c.sourceInfo.path.slice(root.length + 1) : c.sourceInfo?.path}`),
	notifications: events.filter((e) => e.type === "extension_ui_request" && e.method === "notify").map((e) => e.message),
	stdioSpawned: [...new Set(markers.filter((m) => m.event === "spawned").map((m) => m.label))].sort(),
	httpContacted: Object.fromEntries(
		Object.keys(httpServers).map((l) => [l, markers.filter((m) => m.label === l).map((m) => `${m.method} auth=${m.authorization}`)]),
	),
	agentDirFiles: readdirSync(agentDir).sort(),
	baseMcpFilesUnchanged: JSON.stringify(watched.map(digest)) === JSON.stringify(before),
	trust: process.argv.includes("--approve") ? "--approve" : "--no-approve",
	stderrTail: stderr.slice(-600),
};
console.log(JSON.stringify(result, null, 2));
if (!keep) rmSync(root, { recursive: true, force: true });
else console.error(`kept ${root}`);
