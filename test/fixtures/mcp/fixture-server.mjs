#!/usr/bin/env node
// Minimal MCP fixture server (synthetic; no network, no credentials).
//
// stdio:  node fixture-server.mjs stdio <markerFile> <serverLabel> [toolName...]
// http:   node fixture-server.mjs http  <markerFile> <serverLabel> <portFile> [toolName...]
//         With HPROF_FIXTURE_REQUIRE_BEARER=<token>, requests without `Authorization: Bearer <token>` get
//         401 (no OAuth discovery metadata is served, so nothing beyond the MCP endpoint is contacted).
//
// Appends one JSON line to <markerFile> when it starts (stdio) or receives a request (http),
// so tests can prove a server was or was not spawned/contacted. Tools echo their arguments.
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const [mode, markerFile, label, ...rest] = process.argv.slice(2);
if (!mode || !markerFile || !label) {
	process.stderr.write("usage: fixture-server.mjs stdio|http <markerFile> <label> ...\n");
	process.exit(2);
}

const mark = (event, extra = {}) =>
	appendFileSync(markerFile, `${JSON.stringify({ label, event, pid: process.pid, ...extra })}\n`);

function handle(message) {
	const { id, method, params } = message;
	if (id === undefined) return undefined; // notification
	switch (method) {
		case "initialize":
			return {
				jsonrpc: "2.0",
				id,
				result: {
					protocolVersion: params?.protocolVersion ?? "2025-06-18",
					capabilities: { tools: {} },
					serverInfo: { name: `fixture-${label}`, version: "0.0.0" },
					instructions: `Synthetic fixture server ${label}.`,
				},
			};
		case "ping":
			return { jsonrpc: "2.0", id, result: {} };
		case "tools/list":
			return {
				jsonrpc: "2.0",
				id,
				result: {
					tools: tools.map((name) => ({
						name,
						description: `Fixture tool ${name} of ${label}`,
						inputSchema: { type: "object", properties: { text: { type: "string" } } },
						annotations: { readOnlyHint: true },
					})),
				},
			};
		case "tools/call":
			return {
				jsonrpc: "2.0",
				id,
				result: { content: [{ type: "text", text: `${label}/${params?.name}: ${JSON.stringify(params?.arguments ?? {})}` }] },
			};
		default:
			return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
	}
}

let tools;
if (mode === "stdio") {
	tools = rest.length > 0 ? rest : ["echo"];
	const token = process.env.HPROF_FIXTURE_TOKEN;
	// HPROF_FIXTURE_NOTE is a non-secret literal recorded verbatim, to check exact value transport.
	mark("spawned", { env: { HPROF_FIXTURE_TOKEN: token === undefined ? "<unset>" : /^synthetic-[a-z0-9-]+$/.test(token) ? token : "<set>", HPROF_FIXTURE_NOTE: process.env.HPROF_FIXTURE_NOTE ?? null }, cwd: process.cwd() });
	let buffer = "";
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (chunk) => {
		buffer += chunk;
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");
			if (!line) continue;
			const reply = handle(JSON.parse(line));
			if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
		}
	});
	process.stdin.on("end", () => process.exit(0));
} else if (mode === "http") {
	const [portFile, ...toolNames] = rest;
	tools = toolNames.length > 0 ? toolNames : ["echo"];
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			mark("request", { method: req.method, path: req.url, authorization: /^Bearer synthetic-[a-z-]+$/.test(req.headers.authorization ?? "") ? req.headers.authorization : req.headers.authorization ? "<present>" : "<absent>" });
			const required = process.env.HPROF_FIXTURE_REQUIRE_BEARER;
			if (required && req.headers.authorization !== `Bearer ${required}`) {
				res.writeHead(401, { "www-authenticate": 'Bearer error="invalid_token"' }).end();
				return;
			}
			if (req.method !== "POST") {
				res.writeHead(405).end();
				return;
			}
			const reply = handle(JSON.parse(body));
			if (!reply) {
				res.writeHead(202).end();
				return;
			}
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
		});
	});
	server.listen(0, "127.0.0.1", () => {
		writeFileSync(portFile, String(server.address().port));
	});
	process.on("SIGTERM", () => server.close(() => process.exit(0)));
} else {
	process.stderr.write(`unknown mode ${mode}\n`);
	process.exit(2);
}
