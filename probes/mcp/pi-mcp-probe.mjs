#!/usr/bin/env node
// Stage A probe: real Pi 1.4.0 RPC session against a synthetic agent dir, HOME and project.
// No model request: only `get_commands` and the `/mcp` extension command are sent.
//
// usage: node probes/mcp/pi-mcp-probe.mjs <scenario> [--keep]
// scenarios: selected | empty | no-mcp | default-extensions | trusted-project | replacement
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(here, "../../test/fixtures/mcp/fixture-server.mjs");
const PI_RELEASE = join(process.env.HOME, ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent");
const PI_CLI = join(PI_RELEASE, "dist/bundle/cli.js");

const scenario = process.argv[2] ?? "selected";
const keep = process.argv.includes("--keep");

const root = mkdtempSync(join(tmpdir(), `hprof-mcp-probe-${scenario}-`));
const home = join(root, "home");
const agentDir = join(root, "agent");
const project = join(root, "project");
const marker = join(root, "markers.jsonl");
for (const dir of [home, agentDir, join(project, ".pi")]) mkdirSync(dir, { recursive: true });

const stdio = (label, ...tools) => ({ command: process.execPath, args: [fixture, "stdio", marker, label, ...tools] });

// Generated (curated) agent-dir mcp.json.
const selected =
	scenario === "empty"
		? {}
		: {
				alpha: { ...stdio("alpha", "echo", "secret_op"), exposure: "direct", toolExposure: { secret_op: "hidden" } },
				"beta-srv": { ...stdio("beta-srv"), env: { HPROF_FIXTURE_TOKEN: "${HPROF_FIXTURE_TOKEN}" } },
				disabled: { ...stdio("disabled"), enabled: false },
			};
writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: selected }, null, 2));

// Project-level config that must never leak into a curated child.
writeFileSync(join(project, ".pi", "mcp.json"), JSON.stringify({ mcpServers: { projectleak: stdio("projectleak"), alpha: { enabled: false } } }));
writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ extensions: ["+builtin:mcp"] }));
// A replacement MCP extension that registers /mcp and its own server.
const replacement = join(root, "replacement-mcp.mjs");
writeFileSync(
	replacement,
	`export default function (pi) {\n  pi.registerCommand("mcp", { description: "replacement", handler: async (_a, ctx) => ctx.ui.notify("replacement /mcp", "info") });\n}\n`,
);
const registering = join(root, "registering-ext.mjs");
writeFileSync(
	registering,
	`export default function (pi) {\n  pi.registerMcpServer("extreg", ${JSON.stringify(stdio("extreg"))});\n}\n`,
);

// Probe-only inspector: reports tool names; loaded explicitly where the scenario says so.
const inspector = join(root, "inspector-ext.mjs");
writeFileSync(
	inspector,
	`export default function (pi) {\n  pi.registerCommand("hprof-tools", { description: "probe", handler: async (_a, ctx) => ctx.ui.notify("TOOLS " + JSON.stringify({ active: pi.getActiveTools().filter((n) => n.startsWith("mcp__") || n === "codemode" || n === "tool_search"), all: pi.getAllTools().map((t) => t.name).filter((n) => n.startsWith("mcp__") || n === "codemode" || n === "tool_search") }), "info") });\n}\n`,
);
const curated = ["--no-session", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files"];
const argsByScenario = {
	selected: [...curated, "--no-extensions", "-e", "builtin:mcp", "--no-approve"],
	empty: [...curated, "--no-extensions", "-e", "builtin:mcp", "--no-approve"],
	"no-mcp": [...curated, "--no-extensions", "-e", "builtin:mcp", "--no-mcp", "--no-approve"],
	"no-extensions-only": [...curated, "--no-extensions", "--no-approve"],
	"default-extensions": [...curated, "--no-approve"],
	"trusted-project": [...curated, "--no-extensions", "-e", "builtin:mcp", "--approve"],
	replacement: [...curated, "--no-extensions", "-e", "builtin:mcp", "-e", replacement, "--no-approve"],
	"extension-registers": [...curated, "--no-extensions", "-e", "builtin:mcp", "-e", registering, "--no-approve"],
};
const args = argsByScenario[scenario] && [...argsByScenario[scenario], ...(process.argv.includes("--inspect") ? ["-e", inspector] : []), ...(process.argv.includes("--codemode") ? ["-e", "builtin:codemode"] : [])];
if (!args) throw new Error(`unknown scenario ${scenario}`);

const env = {
	PATH: process.env.PATH,
	HOME: home,
	PI_CODING_AGENT_DIR: agentDir,
	PI_OFFLINE: "1",
	HPROF_FIXTURE_TOKEN: "synthetic-not-a-secret",
};
const child = spawn(process.execPath, [PI_CLI, "--mode", "rpc", ...args], { cwd: project, env, stdio: ["pipe", "pipe", "pipe"] });
const events = [];
let stderr = "";
let buf = "";
child.stderr.on("data", (c) => (stderr += c));
child.stdout.on("data", (c) => {
	buf += c;
	let i = buf.indexOf("\n");
	while (i >= 0) {
		const line = buf.slice(0, i).trim();
		buf = buf.slice(i + 1);
		i = buf.indexOf("\n");
		if (line) events.push(JSON.parse(line));
	}
});
const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred, ms = 15000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const hit = events.find(pred);
		if (hit) return hit;
		await sleep(50);
	}
	return undefined;
};

send({ id: "cmds", type: "get_commands" });
const cmds = await waitFor((e) => e.type === "response" && e.id === "cmds");
await sleep(1500); // let background connections start
send({ id: "status", type: "prompt", message: "/mcp" });
const promptResp = await waitFor((e) => e.type === "response" && e.id === "status", 5000);
await sleep(500);
send({ id: "tools", type: "prompt", message: "/hprof-tools" });
await waitFor((e) => e.type === "response" && e.id === "tools", 5000);
await sleep(500);
child.stdin.end();
child.kill("SIGTERM");
await new Promise((r) => child.once("exit", r));

const markers = existsSync(marker)
	? readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
	: [];
const result = {
	scenario,
	piVersion: JSON.parse(readFileSync(join(PI_RELEASE, "package.json"), "utf8")).version,
	args,
	commands: cmds?.data?.commands?.map((c) => `${c.name}@${c.sourceInfo?.path ?? c.source}`) ?? null,
	notifications: events.filter((e) => e.type === "extension_ui_request" && e.method === "notify").map((e) => e.message),
	promptResponse: promptResp ? { success: promptResp.success, error: promptResp.error } : null,
	spawned: [...new Set(markers.filter((m) => m.event === "spawned").map((m) => m.label))].sort(),
	markerDetails: markers,
	stderrTail: stderr.slice(-800),
};
console.log(JSON.stringify(result, null, 2));
if (!keep) rmSync(root, { recursive: true, force: true });
else console.error(`kept ${root}`);
