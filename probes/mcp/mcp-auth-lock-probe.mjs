#!/usr/bin/env node
// Stage A probe: Pi 1.4.0 MCP OAuth store keying and lock identity, using the REAL installed classes
// (dist/extensions/mcp/oauth.js, dist/core/auth-storage.js) on synthetic temp files. No network, no
// real credentials. Compares the canonical route (every process uses agentDir=base) with symlink
// aliases (each profile agentDir has mcp-auth.json -> base/mcp-auth.json).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PI = join(process.env.HOME, ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent/dist");
const { McpOAuthCredentialStore } = await import(join(PI, "extensions/mcp/oauth.js"));
const { FileAuthStorageBackend } = await import(join(PI, "core/auth-storage.js"));

const root = mkdtempSync(join(tmpdir(), "hprof-mcp-auth-lock-"));
const base = join(root, "base");
const profA = join(root, "profile-a");
const profB = join(root, "profile-b");
for (const d of [base, profA, profB]) mkdirSync(d, { recursive: true });
writeFileSync(join(base, "mcp-auth.json"), "{}\n");
symlinkSync(join(base, "mcp-auth.json"), join(profA, "mcp-auth.json"));
symlinkSync(join(base, "mcp-auth.json"), join(profB, "mcp-auth.json"));
const URL_ = "http://127.0.0.1:9/mcp";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Default-constructed store, exactly as createMcpExtension does (index.js:265), under a given agent dir. */
function storeFor(agentDir) {
	const prev = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		return new McpOAuthCredentialStore();
	} finally {
		if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prev;
	}
}

/** Does B enter the per-server refresh lock while A holds it? */
async function refreshOverlap(storeA, storeB) {
	const order = [];
	const a = storeA.forServer("srv", URL_).withRefreshLock(async () => {
		order.push("A-enter");
		await sleep(400);
		order.push("A-exit");
	});
	await sleep(50);
	const b = storeB.forServer("srv", URL_).withRefreshLock(async () => {
		order.push("B-enter");
	});
	await Promise.all([a, b]);
	return { order, bEnteredWhileAHeld: order.indexOf("B-enter") < order.indexOf("A-exit") };
}

/** Storage-lock lost update: A holds its storage lock (read snapshot), B saves, A writes stale snapshot. */
function storageLostUpdate(pathA, pathB) {
	writeFileSync(join(base, "mcp-auth.json"), "{}\n");
	const backendA = new FileAuthStorageBackend(pathA);
	const storeB = new McpOAuthCredentialStore(new FileAuthStorageBackend(pathB));
	let bError = null;
	backendA.withLock((current) => {
		const snapshot = JSON.parse(current || "{}");
		try {
			storeB.forServer("writer-b", URL_).save({ tokens: { access_token: "synthetic-b" } });
		} catch (e) {
			bError = e.code ?? e.message;
		}
		snapshot["mcp__writer_a|" + URL_] = { tokens: { access_token: "synthetic-a" } };
		return { result: undefined, next: JSON.stringify(snapshot) };
	});
	const finalKeys = Object.keys(JSON.parse(readFileSync(join(base, "mcp-auth.json"), "utf8")));
	return { bBlocked: bError, finalKeys, writerBSurvived: finalKeys.some((k) => k.startsWith("mcp__writer_b|")) };
}

// Keying: name normalisation and URL normalisation.
const keyStore = storeFor(base);
keyStore.forServer("my-srv", "http://127.0.0.1:9/mcp").save({ tokens: { access_token: "synthetic-k" } });
const keyed = Object.keys(JSON.parse(readFileSync(join(base, "mcp-auth.json"), "utf8")));
const sharedAcrossDashUnderscore = keyStore.tokens("my_srv", "http://127.0.0.1:9/mcp")?.access_token === "synthetic-k";
const differentNameSeparate = keyStore.tokens("other", "http://127.0.0.1:9/mcp") === undefined;

const result = {
	piVersion: JSON.parse(readFileSync(join(PI, "../package.json"), "utf8")).version,
	keying: { keys: keyed, sharedAcrossDashUnderscore, differentNameSeparate },
	canonicalRefresh: await refreshOverlap(storeFor(base), storeFor(base)),
	aliasRefresh: await refreshOverlap(storeFor(profA), storeFor(profB)),
	canonicalStorage: storageLostUpdate(join(base, "mcp-auth.json"), join(base, "mcp-auth.json")),
	aliasStorage: storageLostUpdate(join(profA, "mcp-auth.json"), join(profB, "mcp-auth.json")),
	lockArtifacts: { base: readdirSync(base).sort(), profileA: readdirSync(profA).sort(), profileB: readdirSync(profB).sort() },
};
console.log(JSON.stringify(result, null, 2));
rmSync(root, { recursive: true, force: true });
