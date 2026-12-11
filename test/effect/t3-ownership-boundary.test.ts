// Three owner-reproduced ownership/public-boundary defects, ported from the preserved repros
// (repro-manager-new-collision, repro-unknown-lease, repro-held-symlink) onto the CURRENT generated
// policy and guarded-manager sources and the REAL installed Pi 1.4.0 public SessionManager.
// Synthetic store only; no provider, identity or real transcript. Skipped when Pi 1.4.0 is absent.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { t3OwnershipSource } from "../../src/integrations/t3/ownership.ts"
import { piSessionLibrarySource } from "../../src/native/pi/session-host.ts"
import { PI } from "./t3/host-fixture.ts"

const available = fs.existsSync(path.join(PI, "dist/index.js"))
const roots: Array<string> = []
afterEach(() => {
  setSystemTime()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const setup = async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-t3-boundary-")))
  roots.push(root)
  const sessionsDir = path.join(root, "sessions")
  const ownersDir = path.join(root, "owners")
  fs.mkdirSync(sessionsDir)
  fs.mkdirSync(ownersDir)
  fs.writeFileSync(path.join(root, "ownership.mjs"), t3OwnershipSource)
  fs.writeFileSync(path.join(root, "session.mjs"), piSessionLibrarySource)
  const ownership = await import(pathToFileURL(path.join(root, "ownership.mjs")).href)
  const session = await import(pathToFileURL(path.join(root, "session.mjs")).href)
  const pi = await import(pathToFileURL(path.join(PI, "dist/index.js")).href)
  const policy = (invocation: string) =>
    ownership.createSessionPolicy({ sessionsDir, ownersDir, profile: "synthetic", variant: "pi", cwd: root, invocation })
  return { root, sessionsDir, ownersDir, ownership, session, pi, policy }
}
const userMessage = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 0 })
const leases = (ownersDir: string) => fs.readdirSync(ownersDir).filter((name) => name.endsWith(".lease")).sort()

describe.skipIf(!available)("T3 ownership boundary repairs on installed Pi 1.4.0", () => {
  test("same NewSessionOptions.id in the same millisecond: the refused writer stays on its own owned file, never the other writer's", async () => {
    const { root, sessionsDir, ownersDir, session, pi, policy } = await setup()
    const a = policy("synthetic-a")
    const b = policy("synthetic-b")
    const ma = session.guardSessionManager(pi.SessionManager.create(root, sessionsDir), a)
    const mb = session.guardSessionManager(pi.SessionManager.create(root, sessionsDir), b)
    // b's prior session is owned and has Pi-written bytes.
    mb.newSession()
    mb.appendMessage(userMessage("b prior"))
    const bPrior = mb.getSessionFile()
    const bPriorBytes = fs.readFileSync(bPrior, "utf8")
    expect(b.isHeld(bPrior)).toBe(true)

    // Controlled clock: the natural same-millisecond collision the owner observed, made deterministic.
    setSystemTime(new Date("2026-01-02T03:04:05.678Z"))
    ma.newSession({ id: "public-same-id" })
    ma.appendMessage(userMessage("a first"))
    const aFile = ma.getSessionFile()
    const aBytes = fs.readFileSync(aFile, "utf8")
    const aLease = fs.readFileSync(path.join(ownersDir, `${path.basename(aFile)}.lease`), "utf8")

    let code: string | undefined
    try {
      mb.newSession({ id: "public-same-id" })
    } catch (error) {
      code = (error as { code?: string }).code
    }
    expect(code).toBe("HPROF_SESSION_BUSY")
    // Prior state, still owned; the other writer's file, lease and bytes untouched.
    expect(mb.getSessionFile()).toBe(bPrior)
    expect(mb.getSessionFile()).not.toBe(aFile)
    expect(b.isHeld(bPrior)).toBe(true)
    expect(b.isHeld(aFile)).toBe(false)
    expect(fs.readFileSync(path.join(ownersDir, `${path.basename(aFile)}.lease`), "utf8")).toBe(aLease)
    // Subsequent public writes land in b's own file only.
    mb.appendMessage(userMessage("b after refusal"))
    expect(fs.readFileSync(aFile, "utf8")).toBe(aBytes)
    expect(fs.readFileSync(bPrior, "utf8").startsWith(bPriorBytes)).toBe(true)
    expect(fs.readFileSync(bPrior, "utf8")).toContain("b after refusal")

    // A manager whose prior path was never owned lands on a fresh generated path owned now.
    const c = policy("synthetic-c")
    const mc = session.guardSessionManager(pi.SessionManager.create(root, sessionsDir), c)
    expect(() => mc.newSession({ id: "public-same-id" })).toThrow("HPROF_SESSION_BUSY")
    const cFile = mc.getSessionFile()
    expect(cFile).not.toBe(aFile)
    expect(c.isHeld(cFile)).toBe(true)
    mc.appendMessage(userMessage("c after refusal"))
    expect(fs.readFileSync(aFile, "utf8")).toBe(aBytes)

    a.dispose()
    b.dispose()
    c.dispose()
    expect(leases(ownersDir)).toEqual([])
  })

  test("an unknown/foreign lease record with a dead same-host pid blocks and is never deleted, by acquire or by parent release", async () => {
    const { root, sessionsDir, ownersDir, ownership, policy } = await setup()
    const file = path.join(sessionsDir, "owned.jsonl")
    const lease = path.join(ownersDir, "owned.jsonl.lease")
    const owner = policy("synthetic-owner")
    owner.adoptSessionFile(file, "new")
    owner.dispose()
    fs.writeFileSync(file, `${JSON.stringify({ type: "session", id: "owned", version: 3, cwd: root })}\n`)
    const dead = 999_999
    expect(() => process.kill(dead, 0)).toThrow()
    const base = { pid: dead, host: os.hostname(), started: null, token: "foreign-token", invocation: "foreign-invocation" }
    const variants = [
      { ...base, version: 99, kind: "foreign-unowned-record", session: "wrong-file" },
      { ...base, version: 99, kind: "hprof-t3-session-lease", session: "owned.jsonl" },
      { ...base, version: 1, kind: "foreign-unowned-record", session: "owned.jsonl" },
      { ...base, version: 1, kind: "hprof-t3-session-lease", session: "wrong-file.jsonl" },
      { pid: dead, host: os.hostname(), started: null, version: 1, kind: "hprof-t3-session-lease", session: "owned.jsonl" }
    ]
    for (const record of variants) {
      const text = `${JSON.stringify(record)}\n`
      fs.writeFileSync(lease, text)
      const next = policy("synthetic-next")
      let code: string | undefined
      try {
        next.checkSessionFile(file, "open")
      } catch (error) {
        code = (error as { code?: string }).code
      }
      expect(code).toBe("HPROF_SESSION_OWNER_UNKNOWN")
      expect(fs.readFileSync(lease, "utf8")).toBe(text)
      next.dispose()
      expect(fs.readFileSync(lease, "utf8")).toBe(text)
      // Parent release for a matching invocation/pid leaves a record that is not exactly this protocol's.
      expect(ownership.releaseInvocationLeases(ownersDir, "foreign-invocation", dead)).toEqual([])
      expect(fs.readFileSync(lease, "utf8")).toBe(text)
    }
    // Control: this protocol's own lease of a verifiably dead owner is still recovered and released.
    fs.writeFileSync(lease, `${JSON.stringify({ ...base, version: 1, kind: "hprof-t3-session-lease", session: "owned.jsonl" })}\n`)
    const recovering = policy("synthetic-recover")
    expect(recovering.checkSessionFile(file, "open")).toBe(file)
    expect(recovering.isHeld(file)).toBe(true)
    recovering.dispose()
    expect(fs.existsSync(lease)).toBe(false)
    fs.writeFileSync(lease, `${JSON.stringify({ ...base, version: 1, kind: "hprof-t3-session-lease", session: "owned.jsonl" })}\n`)
    expect(ownership.releaseInvocationLeases(ownersDir, "foreign-invocation", dead)).toEqual(["owned.jsonl"])
    expect(fs.existsSync(lease)).toBe(false)
  })

  test("a held owned path replaced by a symlink (or hard link) is revalidated at every transition before Pi reads it", async () => {
    const { root, sessionsDir, session, pi, policy } = await setup()
    const file = path.join(sessionsDir, "owned.jsonl")
    const foreign = path.join(root, "foreign.jsonl")
    const header = (id: string) => `${JSON.stringify({ type: "session", version: 3, id, cwd: root, timestamp: new Date(0).toISOString() })}\n`
    const owner = policy("synthetic-owner")
    owner.adoptSessionFile(file, "new")
    fs.writeFileSync(file, header("owned"))
    fs.writeFileSync(foreign, header("foreign-canary"))
    const manager = session.guardSessionManager(pi.SessionManager.open(file, sessionsDir), owner)
    // Control: a held regular owned file still re-activates.
    manager.setSessionFile(file)
    expect(manager.getSessionId()).toBe("owned")

    fs.unlinkSync(file)
    fs.symlinkSync(foreign, file)
    expect(() => manager.setSessionFile(file)).toThrow("HPROF_SESSION_REFUSED")
    expect(manager.getSessionId()).not.toBe("foreign-canary")
    for (const operation of ["switch", "resume", "open", "fork"]) {
      expect(() => owner.checkSessionFile(file, operation)).toThrow("HPROF_SESSION_REFUSED")
    }
    // A multiply linked replacement is refused the same way; the held lease is kept, not dropped.
    fs.unlinkSync(file)
    fs.linkSync(foreign, file)
    expect(() => manager.setSessionFile(file)).toThrow("HPROF_SESSION_REFUSED")
    expect(manager.getSessionId()).not.toBe("foreign-canary")
    expect(owner.isHeld(file)).toBe(true)
    owner.dispose()
  })
})
