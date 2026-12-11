// The generated caller-group lifetime (session host library) against a SYNTHETIC process table and a
// RECORDING signal sink: no real process is signalled. Group membership is not process-generation
// identity: cleanup must address only processes whose creation identity (ps lstart, as recorded when
// they were observed) still matches, keep legitimately reparented descendants stoppable, and never
// let an unknown or recycled identity authorize a signal. The exit sweep owns orphans only when the
// caller group is exclusively this invocation's. Checked at the table's 1 s lstart granularity only.
import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { piSessionLibrarySource } from "../../src/native/pi/session-host.ts"

const scratch: Array<string> = []
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

interface Row { readonly pid: number | "self" | "parent"; readonly ppid: number | "self" | "parent"; readonly pgid?: number; readonly lstart: string }
type Step = { readonly table: ReadonlyArray<Row> } & ({ readonly call: "identify"; readonly pid: number } | { readonly call: "list" } | { readonly call: "kill"; readonly signal: string } | { readonly call: "sweep" })

/**
 * Run STEPS in a fresh Node process with `ps` and `process.kill` replaced. `list` stores the
 * returned snapshot as `known`; `kill` signals `root` with that snapshot; results are the
 * non-zero signals each step addressed. GROUP is the caller group (or "parent" for the host's parent).
 */
const run = (group: number | "parent", steps: ReadonlyArray<Step>) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-group-identity-")))
  scratch.push(dir)
  const lib = path.join(dir, "session.mjs")
  fs.writeFileSync(lib, piSessionLibrarySource)
  const code = `
    import { createRequire, syncBuiltinESMExports } from "node:module";
    const require = createRequire(import.meta.url);
    const cp = require("node:child_process");
    const steps = ${JSON.stringify(steps)};
    const resolve = (v) => v === "self" ? process.pid : v === "parent" ? process.ppid : v;
    const GROUP = resolve(${JSON.stringify(group)});
    let current = steps[0].table;
    cp.execFileSync = (file, args) => {
      if (file !== "/bin/ps") throw new Error("unexpected program " + file);
      if (args.join(" ") === "-o pgid= -p " + process.pid) return GROUP + "\\n";
      if (args[0] === "-A" && args[1] === "-o") {
        const columns = args[2].replace(/=/g, "").split(",");
        return current.map((row) => columns.map((c) => c === "pid" ? resolve(row.pid) : c === "ppid" ? resolve(row.ppid) : c === "pgid" ? (row.pgid ?? GROUP) : row.lstart).join(" ")).join("\\n") + "\\n";
      }
      throw new Error("unexpected probe " + args.join(" "));
    };
    syncBuiltinESMExports();
    let calls = [];
    process.kill = (pid, signal) => { calls.push({ pid, signal }); return true; };
    const { callerGroupLifetime } = await import(${JSON.stringify(pathToFileURL(lib).href)});
    const lifetime = await callerGroupLifetime();
    let root; let known = [];
    const out = [];
    for (const step of steps) {
      current = step.table; calls = [];
      if (step.call === "identify") root = typeof lifetime.identify === "function" ? lifetime.identify(step.pid) : step.pid;
      else if (step.call === "list") known = lifetime.killTree(root, 0);
      else if (step.call === "kill") lifetime.killTree(root, step.signal, known);
      else if (step.call === "sweep") lifetime.sweep(0);
      out.push(calls.filter((c) => c.signal !== 0).map((c) => c.pid + ":" + c.signal));
    }
    process.stdout.write(JSON.stringify({ self: process.pid, parent: process.ppid, out }));
  `
  const result = spawnSync("node", ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 15_000 })
  if (result.status !== 0) throw new Error(`synthetic run failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as { self: number; parent: number; out: Array<Array<string>> }
}

const T0 = "Mon Dec  7 09:00:00 2026"
const T1 = "Mon Dec  7 10:00:01 2026"
const T2 = "Mon Dec  7 10:00:02 2026"
const T3 = "Mon Dec  7 10:00:03 2026"
const T9 = "Mon Dec  7 10:05:09 2026"

// The caller-group lifetime refuses Windows (HPROF_SESSION_REFUSED) before reading any process table.
describe.skipIf(process.platform === "win32")("caller-group cleanup identity", () => {
  // Snapshot 1: tool root 201 (child of the host) -> 202 -> 203, all in the caller group.
  const first: ReadonlyArray<Row> = [
    { pid: "self", ppid: "parent", lstart: T0 },
    { pid: 201, ppid: "self", lstart: T1 },
    { pid: 202, ppid: 201, lstart: T2 },
    { pid: 203, ppid: 202, lstart: T3 }
  ]

  test("a recycled pid in the same group is never addressed; a legitimately reparented descendant still is", () => {
    // Snapshot 2: 202 exited and its pid now belongs to a DIFFERENT process (another job 999, same group);
    // 203 was reparented to launchd (same incarnation); 201 started 204.
    const second: ReadonlyArray<Row> = [
      { pid: "self", ppid: "parent", lstart: T0 },
      { pid: 201, ppid: "self", lstart: T1 },
      { pid: 204, ppid: 201, lstart: T9 },
      { pid: 203, ppid: 1, lstart: T3 },
      { pid: 999, ppid: "self", lstart: T9 },
      { pid: 202, ppid: 999, lstart: T9 }
    ]
    const { out } = run(12345, [{ table: first, call: "identify", pid: 201 }, { table: first, call: "list" }, { table: second, call: "kill", signal: "SIGKILL" }])
    const addressed = out[2]!
    expect(addressed).not.toContain("202:SIGKILL")
    expect(addressed).not.toContain("999:SIGKILL")
    expect([...addressed].sort()).toEqual(["201:SIGKILL", "203:SIGKILL", "204:SIGKILL"])
  })

  test("a recycled ROOT pid authorizes nothing; remembered descendants with matching identity stay stoppable", () => {
    // Snapshot 3: 201 is a new incarnation (different start) with its own child 205.
    const third: ReadonlyArray<Row> = [
      { pid: "self", ppid: "parent", lstart: T0 },
      { pid: 201, ppid: "self", lstart: T9 },
      { pid: 205, ppid: 201, lstart: T9 },
      { pid: 203, ppid: 1, lstart: T3 }
    ]
    const { out } = run(12345, [{ table: first, call: "identify", pid: 201 }, { table: first, call: "list" }, { table: third, call: "kill", signal: "SIGTERM" }])
    expect(out[2]).toEqual(["203:SIGTERM"])
  })

  test("exit sweep: live host descendants always; orphans started after the host only in an exclusive caller group; never the host, its parent, earlier or foreign-group processes", () => {
    const table: ReadonlyArray<Row> = [
      { pid: "parent", ppid: 1, lstart: T0 },
      { pid: "self", ppid: "parent", lstart: T1 },
      { pid: 301, ppid: "self", lstart: T2 }, // live tool/MCP descendant
      { pid: 302, ppid: 301, lstart: T3 },
      { pid: 303, ppid: 1, lstart: T9 }, // orphaned background job, started after the host
      { pid: 304, ppid: 303, lstart: T9 },
      { pid: 305, ppid: 1, lstart: T0 }, // orphan that predates the host: not provably ours
      { pid: 306, ppid: 1, pgid: 777, lstart: T9 } // another group
    ]
    const exclusive = run("parent", [{ table, call: "sweep" }]).out[0]!
    expect([...new Set(exclusive.map((s) => s.split(":")[0]))].sort()).toEqual(["301", "302", "303", "304"])
    expect(exclusive.filter((s) => s.endsWith(":SIGTERM")).length).toBe(4)
    // A shared caller group (not led by this invocation): orphans are ambiguous and left alone.
    const shared = run(12345, [{ table, call: "sweep" }]).out[0]!
    expect([...new Set(shared.map((s) => s.split(":")[0]))].sort()).toEqual(["301", "302"])
  })
})
