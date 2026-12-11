// T3 persistent ownership and caller-group lifetime (acceptance A10-A12, A15-A18, A26) on the CURRENT
// production artifact: actual hprof processes (each in its own process group, as T3 spawns it), the
// generated guarded SDK host on the REAL installed Pi 1.4.0 with stock runRpcMode, and the real
// filesystem. Synthetic registration/auth/models/transcripts only; no provider request or model turn.
//
// Fresh/--session starts here go through test/fixtures/t3/synthetic-real-entry.ts: the production path
// with one explicit synthetic trusted role-policy seam (no tools, no hook), so ownership is checked
// without T3 supervision inputs; t3-real-session.test.ts runs the production real role. The CLI fork uses the production
// entry unchanged. Skipped when Pi 1.4.0 or Node 24 is absent.
import { afterEach, describe, expect, test } from "bun:test"
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { PI_SESSION_LIBRARY_FILE, piSessionLibrarySource } from "../../src/native/pi/session-host.ts"
import { processStartIdentity, t3OwnershipSource } from "../../src/integrations/t3/ownership.ts"
import { main } from "./launch/helpers.ts"
import { available, environment, hostFixture, type HostFixture, NODE, PI } from "./t3/host-fixture.ts"

const SYNTHETIC = path.join(import.meta.dir, "../fixtures/t3/synthetic-real-entry.ts")
const HOOK = "/nonexistent/t3-permission-hook.ts"
const REAL = ["--mode", "rpc", "--extension", HOOK]
const resume = (file: string) => ["--mode", "rpc", "--session", file, "--extension", HOOK]
const CAPABILITY = ["--mode", "rpc", "--no-session", "--offline", "--no-extensions", "--no-tools"]
const INVENTORY = ["--mode", "rpc", "--no-session", "--offline"]
const forkArgv = (source: string) => ["--mode", "rpc", "--offline", "--no-extensions", "--no-tools", "--fork", source]

const live: Array<ChildProcess> = []
afterEach(() => {
  for (const child of live.splice(0)) {
    try {
      process.kill(-child.pid!, "SIGKILL")
    } catch {
      // already gone
    }
  }
})

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (what: string, predicate: () => boolean, timeout = 15_000) => {
  const end = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await delay(25)
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}
const pgid = (pid: number) => Number(spawnSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim())

type Entry = "synthetic" | "production"
interface Client {
  readonly pid: number
  readonly send: (body: Record<string, unknown>) => Promise<any>
  readonly close: () => Promise<Exit>
  readonly exited: Promise<Exit>
  readonly events: Array<any>
  readonly stderr: () => string
}
interface Exit { readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly stdout: Array<string>; readonly stderr: string }

/** One hprof t3-pi process in its OWN process group (T3 owns the group), driven as a JSONL RPC client. */
const launch = (f: HostFixture, argv: ReadonlyArray<string>, options: { readonly entry?: Entry; readonly cwd?: string } = {}): Client => {
  const command = options.entry === "production"
    ? [main, "t3-pi", "ui-expert", "pi", "--", ...argv]
    : [SYNTHETIC, "ui-expert", "pi", "--", ...argv]
  const child = spawn(process.execPath, command, { cwd: options.cwd ?? f.caller, env: environment(f), stdio: ["pipe", "pipe", "pipe"], detached: true })
  live.push(child)
  const lines: Array<string> = []
  const events: Array<any> = []
  const waiting = new Map<string, (message: any) => void>()
  let pending = ""
  let stderr = ""
  child.stdout!.setEncoding("utf8")
  child.stdout!.on("data", (chunk: string) => {
    pending += chunk
    let index
    while ((index = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, index)
      pending = pending.slice(index + 1)
      lines.push(line)
      const message = JSON.parse(line)
      if (message.type === "response" && waiting.has(message.id)) {
        waiting.get(message.id)!(message)
        waiting.delete(message.id)
      } else events.push(message)
    }
  })
  child.stderr!.setEncoding("utf8")
  child.stderr!.on("data", (chunk: string) => { stderr += chunk })
  const exited = new Promise<Exit>((resolve) => child.once("close", (code, signal) => resolve({ code, signal, stdout: lines, stderr })))
  let serial = 0
  const send = (body: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    const id = `t3-${++serial}`
    const timer = setTimeout(() => reject(new Error(`no response to ${String(body.type)}; stderr: ${stderr}`)), 20_000)
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin!.write(`${JSON.stringify({ id, ...body })}\n`)
  })
  const close = () => {
    child.stdin!.end()
    return exited
  }
  return { pid: child.pid!, send, close, exited, events, stderr: () => stderr }
}
/** Run to completion with stdin closed. */
const once = async (f: HostFixture, argv: ReadonlyArray<string>, options: { readonly entry?: Entry; readonly cwd?: string } = {}) => {
  const client = launch(f, argv, options)
  return client.close()
}

const store = (f: HostFixture) => ({ sessions: path.join(f.variantRoot, "sessions"), owners: path.join(f.variantRoot, "session-owners") })
const leaseOf = (f: HostFixture, file: string) => {
  const text = fs.readFileSync(path.join(store(f).owners, `${path.basename(file)}.lease`), "utf8")
  return { text, ...JSON.parse(text) }
}
const hasLease = (f: HostFixture, file: string) => fs.existsSync(path.join(store(f).owners, `${path.basename(file)}.lease`))
const recordOf = (f: HostFixture, file: string) => JSON.parse(fs.readFileSync(path.join(store(f).owners, `${path.basename(file)}.json`), "utf8"))
const header = (file: string) => JSON.parse(fs.readFileSync(file, "utf8").split("\n")[0]!)
const extensionErrors = (client: Client) => client.events.filter((m) => m.type === "extension_error").map((m) => String(m.error))

/** A fresh owned session with one Pi-written conversation entry; returns the client and file. */
const ownedSession = async (f: HostFixture, note = "first", cwd?: string) => {
  const client = launch(f, REAL, cwd ? { cwd } : {})
  const state = await client.send({ type: "get_state" })
  const file = state.data.sessionFile as string
  await client.send({ type: "prompt", message: `/fixture-persist ${note}` })
  await waitFor("the session file", () => fs.existsSync(file))
  return { client, file }
}

describe.skipIf(!available)("T3 persistent session ownership on installed Pi 1.4.0", () => {
  test("A15/A10: owned fresh sessions; probes and two threads coexist; duplicate resume is refused before a second writer; EOF releases; same-cwd restart resumes", async () => {
    const f = hostFixture({ ownership: true })
    const { client: a, file: p } = await ownedSession(f, "thread a")
    const caller = fs.realpathSync(f.caller)
    // Owned only in this profile/variant store; the record is persistent and nonsecret, the lease names the HOST pid.
    expect(path.dirname(p)).toBe(store(f).sessions)
    expect(recordOf(f, p)).toMatchObject({ version: 1, kind: "hprof-t3-session", session: path.basename(p), profile: "ui-expert", variant: "pi", cwd: caller, parent: null })
    const leaseA = leaseOf(f, p)
    expect(leaseA).toMatchObject({ kind: "hprof-t3-session-lease", host: os.hostname() })
    expect(leaseA.pid).not.toBe(a.pid)
    expect(pgid(leaseA.pid)).toBe(a.pid) // the SDK host stays in the caller's group; nothing detached
    expect(leaseA.started).toBe(processStartIdentity(leaseA.pid))

    // A second thread, an inventory and a capability probe overlap with thread A.
    const { client: b, file: q } = await ownedSession(f, "thread b")
    expect(q).not.toBe(p)
    const inventory = launch(f, INVENTORY, { entry: "production" })
    const capability = launch(f, CAPABILITY, { entry: "production" })
    expect((await inventory.send({ type: "get_state" })).success).toBe(true)
    expect((await capability.send({ type: "get_state" })).success).toBe(true)
    expect(fs.readdirSync(f.invocations).length).toBe(4)

    // Duplicate resume of A's file: refused before activation; nothing written; A keeps its lease.
    const bytes = fs.readFileSync(p, "utf8")
    const duplicate = await once(f, resume(p))
    expect(duplicate.code).toBe(1)
    expect(duplicate.stdout).toEqual([])
    expect(duplicate.stderr).toContain("HPROF_SESSION_BUSY")
    expect(fs.readFileSync(p, "utf8")).toBe(bytes)
    expect(leaseOf(f, p).text).toBe(leaseA.text)

    for (const client of [inventory, capability, b]) expect((await client.close()).code).toBe(0)
    // EOF: stock shutdown, then the host's exit releases its lease; the transcript and record stay.
    expect((await a.close()).code).toBe(0)
    expect(hasLease(f, p)).toBe(false)
    expect(fs.readFileSync(p, "utf8")).toBe(bytes)
    expect(fs.readdirSync(f.invocations)).toEqual([])

    // Same-cwd restart resumes the exact file; Pi appends to it.
    const restarted = launch(f, resume(p))
    expect((await restarted.send({ type: "get_state" })).data.sessionFile).toBe(p)
    await restarted.send({ type: "prompt", message: "/fixture-persist again" })
    await waitFor("the resumed append", () => fs.readFileSync(p, "utf8").length > bytes.length)
    expect(fs.readFileSync(p, "utf8").startsWith(bytes)).toBe(true)
    expect((await restarted.close()).code).toBe(0)
    expect(hasLease(f, p)).toBe(false)
  }, 120_000)

  test("A26: wrong cwd, unknown/legacy, symlink and hard-link escapes, cross-profile and cross-variant paths are refused before Pi reads them", async () => {
    const f = hostFixture({ ownership: true })
    const { client, file: p } = await ownedSession(f)
    expect((await client.close()).code).toBe(0)
    const { sessions, owners } = store(f)
    const legacy = path.join(sessions, "2020-01-01T00-00-00-000Z_legacy.jsonl")
    fs.copyFileSync(f.foreign, legacy)
    const link = path.join(sessions, "2020-01-01T00-00-00-000Z_link.jsonl")
    fs.symlinkSync(f.foreign, link)
    const hard = path.join(sessions, "2020-01-01T00-00-00-000Z_hard.jsonl")
    fs.linkSync(f.foreign, hard)
    fs.writeFileSync(path.join(owners, `${path.basename(hard)}.json`), JSON.stringify({ version: 1, kind: "hprof-t3-session", session: path.basename(hard), profile: "ui-expert", variant: "pi", cwd: fs.realpathSync(f.caller) }))
    const variant = path.join(sessions, "2020-01-01T00-00-00-000Z_variant.jsonl")
    fs.copyFileSync(p, variant)
    fs.writeFileSync(path.join(owners, `${path.basename(variant)}.json`), JSON.stringify({ ...recordOf(f, p), session: path.basename(variant), variant: "claude-bridge" }))
    const otherProfile = path.join(f.root, "state", "integrations", "t3", "profiles", "other", "pi", "sessions", path.basename(p))
    fs.mkdirSync(path.dirname(otherProfile), { recursive: true })
    fs.copyFileSync(p, otherProfile)
    const elsewhere = path.join(f.root, "work2")
    fs.mkdirSync(elsewhere)
    // Unreadable targets prove the refusal precedes any transcript read (an open would fail with EACCES instead).
    const targets = [legacy, variant, otherProfile, f.foreign]
    const before = new Map([...targets, p].map((file) => [file, fs.readFileSync(file, "utf8")]))
    for (const file of targets) fs.chmodSync(file, 0o000)
    for (const [file, cwd, reason] of [
      [p, elsewhere, "another working directory"],
      [legacy, f.caller, "not an hprof-owned session"],
      [link, f.caller, "not a regular single-link"],
      [hard, f.caller, "not a regular single-link"],
      [variant, f.caller, "another profile or variant"],
      [otherProfile, f.caller, "outside this profile/variant session store"],
      [f.foreign, f.caller, "outside this profile/variant session store"]
    ] as const) {
      const r = await once(f, resume(file), { cwd })
      expect(r.code, `${file}: ${r.stderr}`).toBe(1)
      expect(r.stdout).toEqual([])
      expect(r.stderr).toContain("HPROF_SESSION_REFUSED")
      expect(r.stderr).toContain(reason)
    }
    for (const file of targets) fs.chmodSync(file, 0o644)
    for (const [file, bytes] of before) expect(fs.readFileSync(file, "utf8")).toBe(bytes)
    expect(fs.readdirSync(owners).filter((name) => name.endsWith(".lease"))).toEqual([])
  }, 90_000)

  test("A10/A26 in-process: direct public-manager new/set, extension resume, RPC switch and denied setup move leases exactly; reload keeps them", async () => {
    const f = hostFixture({ ownership: true })
    const { client: other, file: busy } = await ownedSession(f, "other writer")
    const { client: idle, file: q } = await ownedSession(f, "idle")
    expect((await idle.close()).code).toBe(0)
    const { client: a, file: p } = await ownedSession(f, "a")
    const legacy = path.join(store(f).sessions, "2020-01-01T00-00-00-000Z_legacy.jsonl")
    fs.copyFileSync(f.foreign, legacy)
    const state = async () => (await a.send({ type: "get_state" })).data.sessionFile as string

    // Direct public manager newSession: the generated path is leased and recorded; the old one released.
    await a.send({ type: "prompt", message: "/fixture-direct-new" })
    const n = await state()
    expect(n).not.toBe(p)
    expect(path.dirname(n)).toBe(store(f).sessions)
    expect(hasLease(f, n) && recordOf(f, n).cwd === fs.realpathSync(f.caller)).toBe(true)
    expect(hasLease(f, p)).toBe(false)

    // Direct setSessionFile to a file another live host writes: refused, manager stays put.
    const busyLease = leaseOf(f, busy).text
    await a.send({ type: "prompt", message: `/fixture-set ${busy}` })
    // Extension resume of the same busy file and of a legacy file: cancelled before Pi opens them.
    await a.send({ type: "prompt", message: `/fixture-resume ${busy}` })
    const rpcLegacy = await a.send({ type: "switch_session", sessionPath: legacy })
    expect(rpcLegacy.data).toEqual({ cancelled: true })
    await delay(150)
    expect(await state()).toBe(n)
    expect(leaseOf(f, busy).text).toBe(busyLease)
    const errors = extensionErrors(a)
    expect(errors.some((e) => e.includes("HPROF_SESSION_BUSY"))).toBe(true)
    expect(errors.some((e) => e.includes("SWITCH_CANCELLED"))).toBe(true)

    // Extension resume of an owned idle file: switched; lease moves from n to q after teardown.
    await a.send({ type: "prompt", message: `/fixture-resume ${q}` })
    await delay(150)
    expect(await state()).toBe(q)
    expect(hasLease(f, q) && !hasLease(f, n)).toBe(true)
    expect(leaseOf(f, q).pid).not.toBe(leaseOf(f, busy).pid)

    // Denied setup after a legitimate new session: error reported, a NEW owned session is current and leased;
    // the prior transcript keeps its bytes.
    await a.send({ type: "prompt", message: "/fixture-persist q note" })
    await waitFor("q written", () => fs.existsSync(q) && fs.readFileSync(q, "utf8").includes("q note"))
    const qBytes = fs.readFileSync(q, "utf8")
    await a.send({ type: "prompt", message: "/fixture-deny" })
    await delay(150)
    expect(fs.readFileSync(q, "utf8")).toBe(qBytes)
    expect(fs.readFileSync(f.foreign, "utf8")).not.toContain("q note")
    const fresh = await state()
    expect(fresh).not.toBe(q)
    expect(hasLease(f, fresh) && !hasLease(f, q)).toBe(true)
    expect(extensionErrors(a).some((e) => e.includes("HPROF_SESSION_REFUSED"))).toBe(true)

    // Reload keeps the lease and the guards.
    await a.send({ type: "prompt", message: "/fixture-reload" })
    expect(hasLease(f, fresh)).toBe(true)
    expect((await a.send({ type: "switch_session", sessionPath: busy })).data).toEqual({ cancelled: true })

    expect((await a.close()).code).toBe(0)
    expect((await other.close()).code).toBe(0)
    expect(fs.readdirSync(store(f).owners).filter((name) => name.endsWith(".lease"))).toEqual([])
  }, 120_000)

  test("A11: production CLI cross-cwd fork creates a distinct owned target in the caller cwd, keeps source bytes, and serves T3's RPC fork/get_state", async () => {
    const f = hostFixture({ ownership: true })
    const { client, file: source } = await ownedSession(f, "first question")
    await client.send({ type: "prompt", message: "/fixture-persist second question" })
    await delay(100)
    expect((await client.close()).code).toBe(0)
    const sourceBytes = fs.readFileSync(source, "utf8")
    const worktree = path.join(f.root, "worktree-2")
    fs.mkdirSync(worktree)
    const target = fs.realpathSync(worktree)

    const fork = launch(f, forkArgv(source), { entry: "production", cwd: worktree })
    const forked = (await fork.send({ type: "get_state" })).data.sessionFile as string
    expect(forked).not.toBe(source)
    expect(path.dirname(forked)).toBe(store(f).sessions)
    expect(header(forked)).toMatchObject({ cwd: target, parentSession: source })
    expect(recordOf(f, forked)).toMatchObject({ cwd: target, parent: path.basename(source), operation: "fork" })
    // T3's next steps over RPC: choose a user message and fork at it, then read state.
    const messages = (await fork.send({ type: "get_fork_messages" })).data.messages
    expect(messages.length).toBe(2)
    const branched = await fork.send({ type: "fork", entryId: messages[1].entryId })
    expect(branched.success && branched.data.cancelled === false).toBe(true)
    const after = (await fork.send({ type: "get_state" })).data.sessionFile as string
    expect(after).not.toBe(forked)
    expect(path.dirname(after)).toBe(store(f).sessions)
    expect(recordOf(f, after)).toMatchObject({ cwd: target, parent: path.basename(forked), operation: "fork" })
    expect(hasLease(f, after) && !hasLease(f, forked)).toBe(true)
    const result = await fork.close()
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout.every((line) => typeof JSON.parse(line).type === "string")).toBe(true)
    expect(fs.readFileSync(source, "utf8")).toBe(sourceBytes)
    expect(hasLease(f, after)).toBe(false)

    // The fork target resumes in the new worktree, not in the source cwd.
    const there = launch(f, resume(forked), { cwd: worktree })
    expect((await there.send({ type: "get_state" })).data.sessionFile).toBe(forked)
    expect((await there.close()).code).toBe(0)
    const wrong = await once(f, resume(forked))
    expect(wrong.stderr).toContain("another working directory")
  }, 120_000)
})

describe.skipIf(!available)("T3 caller-group lifetime and dead-owner recovery", () => {
  test("A16: group TERM is observed, not forwarded: the host disposes, hprof reaps, cleans up once and exits with the host's native status", async () => {
    const f = hostFixture({ ownership: true })
    const { client, file } = await ownedSession(f)
    const host = leaseOf(f, file).pid
    expect(pgid(host)).toBe(client.pid)
    process.kill(-client.pid, "SIGTERM")
    const exit = await client.exited
    // Stock RPC answers SIGTERM with dispose + exit 143; hprof passes that status through unchanged.
    expect(exit.code).toBe(143)
    expect(alive(host)).toBe(false)
    expect(hasLease(f, file)).toBe(false)
    expect(fs.readdirSync(f.invocations)).toEqual([])
    expect(fs.existsSync(file)).toBe(true)
  }, 60_000)

  test("A17: HUP, INT and a repeated TERM keep native status/signal death; cleanup runs once; nothing survives", async () => {
    const f = hostFixture({ ownership: true })
    const run = async (signals: ReadonlyArray<NodeJS.Signals>) => {
      const { client, file } = await ownedSession(f)
      const host = leaseOf(f, file).pid
      for (const signal of signals) {
        try {
          process.kill(-client.pid, signal)
        } catch {
          // the group already exited
        }
        await delay(20)
      }
      const exit = await client.exited
      await waitFor("host exit", () => !alive(host))
      expect(hasLease(f, file)).toBe(false)
      expect(fs.readdirSync(f.invocations)).toEqual([])
      return { code: exit.code, signal: exit.signal }
    }
    expect(await run(["SIGHUP"])).toEqual({ code: 129, signal: null })
    // Node's default INT disposition kills the host; hprof reaps it, releases its leases and re-raises INT.
    expect(await run(["SIGINT"])).toEqual({ code: null, signal: "SIGINT" })
    // A second TERM during disposal: stock RPC already removed its handler, so the host may die by TERM.
    const repeated = await run(["SIGTERM", "SIGTERM"])
    expect([JSON.stringify({ code: 143, signal: null }), JSON.stringify({ code: null, signal: "SIGTERM" })]).toContain(JSON.stringify(repeated))
  }, 90_000)

  test("A16/A18: slow disposal cut by T3's one-second KILL leaves only stale state; a later launch recovers the dead root and lease without touching the transcript", async () => {
    const f = hostFixture({ ownership: true })
    const { client, file } = await ownedSession(f)
    const bytes = fs.readFileSync(file, "utf8")
    const host = leaseOf(f, file).pid
    const [root] = fs.readdirSync(f.invocations)
    fs.writeFileSync(path.join(f.markers, "slow-shutdown"), "1")
    process.kill(-client.pid, "SIGTERM")
    await delay(1000)
    process.kill(-client.pid, "SIGKILL")
    const exit = await client.exited
    expect(exit.signal).toBe("SIGKILL")
    await waitFor("host death", () => !alive(host))
    // No graceful-cleanup claim: the lease and the invocation root are left behind, recognizably stale.
    expect(leaseOf(f, file).pid).toBe(host)
    expect(fs.readdirSync(f.invocations)).toEqual([root!])
    fs.rmSync(path.join(f.markers, "slow-shutdown"))

    // The next launch reclaims the dead root (owner and host both verifiably dead) and, on resume, the dead lease.
    const again = launch(f, resume(file))
    expect((await again.send({ type: "get_state" })).data.sessionFile).toBe(file)
    expect(fs.readdirSync(f.invocations).includes(root!)).toBe(false)
    expect(leaseOf(f, file).pid).not.toBe(host)
    expect((await again.close()).code).toBe(0)
    expect(fs.readFileSync(file, "utf8")).toBe(bytes)
  }, 90_000)

  test("A18: live, reused-pid, foreign, unknown and gated owners: only verifiably dead ones are recovered; nothing is signalled", async () => {
    const f = hostFixture({ ownership: true })
    const { client, file } = await ownedSession(f)
    expect((await client.close()).code).toBe(0)
    const lease = path.join(store(f).owners, `${path.basename(file)}.lease`)
    const me = { pid: process.pid, host: os.hostname(), started: processStartIdentity(process.pid) }
    const exited = spawnSync("/usr/bin/true").pid
    const write = (record: unknown) => fs.writeFileSync(lease, typeof record === "string" ? record : `${JSON.stringify({ version: 1, kind: "hprof-t3-session-lease", session: path.basename(file), invocation: "x", token: "t", ...record as object })}\n`)
    const attempt = async () => {
      const r = launch(f, resume(file))
      const first = await Promise.race([r.send({ type: "get_state" }).then((s) => s.data.sessionFile === file), r.exited.then(() => false)])
      return { ok: first, exit: await r.close() }
    }
    // Live same-host owner (this test process, matching start time): busy, lease untouched, owner unharmed.
    write(me)
    const liveText = fs.readFileSync(lease, "utf8")
    const live = await attempt()
    expect(live.ok).toBe(false)
    expect(live.exit.stderr).toContain("HPROF_SESSION_BUSY")
    expect(fs.readFileSync(lease, "utf8")).toBe(liveText)
    // Other host, unparsable, and an alive pid without a start time: unknown/foreign, never recovered.
    for (const record of [{ ...me, host: "another-host" }, "{not json", { pid: process.pid, host: me.host }]) {
      write(record)
      const text = fs.readFileSync(lease, "utf8")
      const r = await attempt()
      expect(r.ok).toBe(false)
      expect(r.exit.stderr).toContain("HPROF_SESSION_OWNER_UNKNOWN")
      expect(fs.readFileSync(lease, "utf8")).toBe(text)
    }
    // A leftover takeover gate fails closed even for a dead owner.
    write({ pid: exited, host: me.host, started: "Thu Jan  1 00:00:00 1970" })
    fs.writeFileSync(`${lease}.takeover`, "{}\n")
    expect((await attempt()).exit.stderr).toContain("takeover gate is held")
    fs.rmSync(`${lease}.takeover`)
    // Dead pid, and a live pid whose start time differs (reused): recovered by takeover.
    for (const record of [{ pid: exited, host: me.host, started: "Thu Jan  1 00:00:00 1970" }, { ...me, started: "Thu Jan  1 00:00:00 1970" }]) {
      write(record)
      const r = await attempt()
      expect(r.ok, r.exit.stderr).toBe(true)
      expect(r.exit.code).toBe(0)
      expect(fs.existsSync(lease)).toBe(false)
    }
    expect(alive(process.pid)).toBe(true)
  }, 120_000)

  test("A18: invocation roots are reclaimed only when hprof owner AND host are verifiably dead on this host", async () => {
    const f = hostFixture({ ownership: true })
    fs.mkdirSync(f.invocations, { recursive: true })
    const exited = spawnSync("/usr/bin/true").pid
    const me = { pid: process.pid, host: os.hostname(), started: processStartIdentity(process.pid) }
    const dead = { pid: exited, host: os.hostname(), started: "Thu Jan  1 00:00:00 1970" }
    const root = (id: string, owner?: unknown, host?: unknown) => {
      const dir = path.join(f.invocations, id)
      fs.mkdirSync(path.join(dir, "agent"), { recursive: true })
      fs.writeFileSync(path.join(dir, "agent", "keep"), id)
      if (owner !== undefined) fs.writeFileSync(path.join(dir, "owner.json"), typeof owner === "string" ? owner : JSON.stringify({ version: 1, kind: "hprof-t3-invocation", ...owner as object }))
      if (host !== undefined) fs.writeFileSync(path.join(dir, "host.json"), JSON.stringify({ version: 1, kind: "hprof-t3-session-host", ...host as object }))
      return id
    }
    const ids = {
      deadBoth: root("00000000-0000-4000-8000-000000000001", dead, dead),
      ownerAlive: root("00000000-0000-4000-8000-000000000002", me, dead),
      hostAlive: root("00000000-0000-4000-8000-000000000003", dead, me),
      noHostRecord: root("00000000-0000-4000-8000-000000000004", dead),
      foreign: root("00000000-0000-4000-8000-000000000005", { ...dead, host: "another-host" }, dead),
      unknownOwner: root("00000000-0000-4000-8000-000000000006", "{", dead),
      noOwner: root("00000000-0000-4000-8000-000000000007"),
      reusedPids: root("00000000-0000-4000-8000-000000000008", { ...me, started: "Thu Jan  1 00:00:00 1970" }, { ...me, started: "Thu Jan  1 00:00:00 1970" })
    }
    expect((await once(f, CAPABILITY, { entry: "production" })).code).toBe(0)
    expect(fs.readdirSync(f.invocations).sort()).toEqual([ids.ownerAlive, ids.hostAlive, ids.noHostRecord, ids.foreign, ids.unknownOwner, ids.noOwner].sort())
    expect(alive(process.pid)).toBe(true)
  }, 60_000)

  test("production CLI edge: a group TERM and an arbitrary nonzero host status pass through verbatim with one stderr diagnostic and clean stdout", async () => {
    const f = hostFixture({ ownership: true })
    const probe = launch(f, CAPABILITY, { entry: "production" })
    await probe.send({ type: "get_state" })
    process.kill(-probe.pid, "SIGTERM")
    const term = await probe.exited
    expect(term.code).toBe(143)
    expect(term.stderr.match(/error\[T3_HOST_EXIT\]/g)?.length).toBe(1)
    expect(term.stdout.every((line) => typeof JSON.parse(line).type === "string")).toBe(true)
    // An extension ends the host with status 42; before this slice every nonzero status collapsed to 1.
    const inventory = launch(f, INVENTORY, { entry: "production" })
    await inventory.send({ type: "get_state" })
    inventory.send({ type: "prompt", message: "/fixture-exit 42" }).catch(() => undefined)
    const exit = await inventory.exited
    expect(exit.code).toBe(42)
    expect(exit.stderr).toContain("exited with status 42")
    expect(exit.stdout.every((line) => typeof JSON.parse(line).type === "string")).toBe(true)
    expect(fs.readdirSync(f.invocations)).toEqual([])
  }, 60_000)
})

describe.skipIf(!available)("broken first: two real writer processes on one owned transcript", () => {
  // The broken copy skips the exclusive lease (everything after the early return is dead code).
  const LEASE_GUARD = "if (held.has(name)) return false;"
  const brokenSource = t3OwnershipSource.replace(LEASE_GUARD, `${LEASE_GUARD} held.add(name); return true;`)

  const writers = (module: "production" | "broken") => {
    const f = hostFixture()
    const dir = path.join(f.root, "modules")
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, PI_SESSION_LIBRARY_FILE), piSessionLibrarySource)
    fs.writeFileSync(path.join(dir, "ownership.mjs"), module === "broken" ? brokenSource : t3OwnershipSource)
    for (const sub of ["sessions", "session-owners"]) fs.mkdirSync(path.join(f.variantRoot, sub), { recursive: true })
    const cwd = fs.realpathSync(f.caller)
    const start = (file: string, id: string) => {
      const child = spawn(NODE!, [path.join(import.meta.dir, "../fixtures/t3/ownership-writer.mjs"), PI, path.join(dir, PI_SESSION_LIBRARY_FILE), path.join(dir, "ownership.mjs"), f.variantRoot, cwd, file, id], {
        cwd, env: { HOME: f.home, PATH: "/usr/bin:/bin", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" }, stdio: ["pipe", "pipe", "pipe"], detached: true
      })
      live.push(child)
      const first = new Promise<any>((resolve) => {
        let out = ""
        child.stdout!.on("data", (chunk) => {
          out += chunk
          if (out.includes("\n")) resolve(JSON.parse(out.slice(0, out.indexOf("\n"))))
        })
        child.once("close", () => resolve({ closed: true }))
      })
      const stop = () => new Promise<void>((resolve) => { child.once("close", () => resolve()); child.stdin!.end() })
      return { first, stop }
    }
    return { start }
  }

  const scenario = async (module: "production" | "broken") => {
    const { start } = writers(module)
    const creator = start("fresh", "00000000-0000-4000-8000-0000000000c0")
    const file = (await creator.first).active as string
    await creator.stop()
    const one = start(file, "00000000-0000-4000-8000-0000000000c1")
    const first = await one.first
    const two = start(file, "00000000-0000-4000-8000-0000000000c2")
    const second = await two.first
    const text = fs.readFileSync(file, "utf8")
    await Promise.all([one.stop(), two.stop()])
    return { first, second, both: text.includes("writer 00000000-0000-4000-8000-0000000000c1") && text.includes("writer 00000000-0000-4000-8000-0000000000c2") }
  }

  test("the broken copy lets a second live process write the same transcript; production refuses it before activation", async () => {
    expect(t3OwnershipSource).toContain(LEASE_GUARD)
    const broken = await scenario("broken")
    expect(broken.first.active && broken.second.active).toBeTruthy()
    expect(broken.both).toBe(true) // two concurrent live writers: the property the lease protects
    const production = await scenario("production")
    expect(typeof production.first.active).toBe("string")
    expect(production.second).toEqual({ refused: "HPROF_SESSION_BUSY" })
    expect(production.both).toBe(false)
  }, 90_000)
})
