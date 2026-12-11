// Test-only stdio MCP server: one `ping` tool (optional `--orphan`, below). At start it spawns a long-lived grandchild and records
// "SERVER_PID GRANDCHILD_PID" in $MARK_DIR/mcp-<pid>, so a test can check both process groups and that
// neither survives the caller's group stop. No network, no credentials.
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const grandchild = spawn("/bin/sleep", ["600"], { stdio: "ignore" });
writeFileSync(join(process.env.MARK_DIR, "mcp-" + process.pid), process.pid + " " + grandchild.pid + "\n");
// --orphan: also leave a descendant whose parent already exited (reparented to launchd, still in the
// caller's group), recorded as "ORPHAN_PID" in $MARK_DIR/orphan-<pid>.
if (process.argv.includes("--orphan")) {
  const orphan = spawnSync("/bin/sh", ["-c", "/bin/sleep 600 </dev/null >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(process.env.MARK_DIR, "orphan-" + process.pid), orphan + "\n");
}
let pending = "";
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pending += chunk;
  for (let i = pending.indexOf("\n"); i >= 0; i = pending.indexOf("\n")) {
    const line = pending.slice(0, i);
    pending = pending.slice(i + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === "initialize") reply(message.id, { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake-stdio", version: "0" } });
    else if (message.method === "tools/list") reply(message.id, { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }] });
    else if (message.method === "tools/call") reply(message.id, { content: [{ type: "text", text: "pong " + process.pid }] });
    else process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown method" } }) + "\n");
  }
});
// Like most stdio servers: exit when the client closes stdin (the grandchild is left to the caller's group).
process.stdin.on("end", () => process.exit(0));
