// Guarded public Pi SDK composition (src/native/pi/session-host.ts) on the REAL installed Pi 1.4.0:
// the generated library is driven by test/fixtures/native-context/session-guards.mjs with synthetic
// HOME/auth/models/transcripts in an empty environment. No provider, auth, network or model turn.
// The owned-store policy in the driver stands in for the later ownership slice's lease policy; the
// shipped default is memoryOnlyPolicy. Skipped when Pi 1.4.0 or node is absent.
import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { piModelSelectionSource, piHostSource } from "../../../src/native/pi/context-host.ts"
import { PI_SESSION_LIBRARY_FILE, piSessionHostSource, piSessionLibrarySource, sessionHostFiles } from "../../../src/native/pi/session-host.ts"

const PI = path.join(os.homedir(), ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent")
const NODE = Bun.which("node")
const available = NODE !== null && fs.existsSync(path.join(PI, "dist/index.js"))
const DRIVER = path.join(import.meta.dir, "../../fixtures/native-context/session-guards.mjs")

const roots: Array<string> = []
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

describe("session host sources", () => {
  test("generated texts are literal (no backticks/placeholders) and share one model-selection fragment", () => {
    for (const text of [piSessionLibrarySource, piSessionHostSource, piModelSelectionSource]) {
      expect(text).not.toContain("`")
      expect(text).not.toContain("${")
    }
    expect(piSessionLibrarySource).toContain(piModelSelectionSource)
    expect(piHostSource).toContain(piModelSelectionSource)
    // Only stock RPC mode is hosted; no protocol implementation is copied.
    expect(piSessionHostSource).toContain("await pi.runRpcMode(runtime);")
    expect(piSessionLibrarySource + piSessionHostSource).not.toMatch(/JSON\.parse\(line\)|readline/)
  })
})

describe.skipIf(!available)("guarded composition on installed Pi 1.4.0", () => {
  let cached: any
  const observe = () => (cached ??= drive())
  const drive = () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-session-guards-")))
    roots.push(root)
    const library = path.join(root, "lib", PI_SESSION_LIBRARY_FILE)
    fs.mkdirSync(path.dirname(library))
    fs.writeFileSync(library, sessionHostFiles({} as any).find((f) => f.relative === PI_SESSION_LIBRARY_FILE)!.content)
    fs.mkdirSync(path.join(root, "scratch"))
    const run = spawnSync(NODE!, [DRIVER, PI, library, path.join(root, "scratch")], {
      env: { HOME: path.join(root, "home"), TMPDIR: root, PATH: "/usr/bin:/bin", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", NO_COLOR: "1" },
      encoding: "utf8",
      timeout: 60_000
    })
    expect(run.status, run.stderr).toBe(0)
    return JSON.parse(run.stdout)
  }

  test("A26 broken-first: a permissive policy lets the production composition activate a foreign transcript; the guarded one refuses everywhere", () => {
    const o = observe()
    // Control: the same composition with a policy that checks nothing activates the foreign file via public setup.
    expect(o.control.activeIsForeign).toBe(true)
    // Startup choices are refused by policy BEFORE public open/forkFrom/create (an unreadable file gives the policy code, not EACCES).
    expect(o.startup).toEqual({ open: "HPROF_SESSION_REFUSED", fork: "HPROF_SESSION_REFUSED", escape: "HPROF_SESSION_REFUSED", freshForeignDir: "HPROF_SESSION_REFUSED" })
    // Explicit switches (foreign and symlink escape) are cancelled and the prior session is retained.
    expect(o.guarded.switchForeign).toEqual({ cancelled: true })
    expect(o.guarded.switchEscape).toEqual({ cancelled: true })
    expect(o.guarded.afterDeniedSwitch).toBe(true)
    // The mandatory early gate itself returns cancellation instead of throwing into dispatch.
    expect(o.guarded.gateCancel).toEqual({ cancel: true })
    // Direct public manager changes are validated; import is refused.
    expect(o.guarded.directSet).toBe("HPROF_SESSION_REFUSED")
    expect(o.guarded.managerAfterDirectSet).toBe(true)
    expect(o.guarded.import).toBe("HPROF_IMPORT_UNSUPPORTED")
    expect(o.foreignIntact).toBe(true)
  }, 90_000)

  test("A10 bindings: denied setup after a legitimate newSession leaves a usable NEW owned session; setup/withSession/reload/fork/resume rebind", () => {
    const g = observe().guarded
    expect(g.runtimeIsAgentSessionRuntime).toBe(true)
    expect(g.managerIsSessionManager && g.managerIdentityStable).toBe(true)
    // Error reported after rebinding; not a transactional rollback; continuation skipped; prior transcript intact.
    expect(g.deniedSetup).toBe("HPROF_SESSION_REFUSED")
    expect(g.afterDeniedSetup).toEqual({ isNew: true, owned: true, withSessionRan: false, firstIntact: true })
    expect(g.reboundAfterDenied && g.newManagerIsSessionManager).toBe(true)
    // A subsequent legitimate setup and its withSession continuation work.
    expect(g.legitSetup.name).toBe("owned setup")
    expect(g.legitSetup.owned).toBe(true)
    expect(typeof g.legitSetup.withSessionCwd).toBe("string")
    // Reload keeps the explicit inputs: managed settings, curated skill only, no tools, gates, and still refuses.
    expect(g.reload).toEqual({ extensionFactoriesReapplied: true, gate: true, defaultModel: "fake-model", skills: ["curated"], activeTools: [], switchForeignAfterReload: { cancelled: true } })
    // Fork of an owned session: distinct owned target, source bytes unchanged; legitimate resume rebinds.
    expect(g.fork).toEqual({ cancelled: false, distinct: true, owned: true, sourceIntact: true })
    expect(g.resume).toEqual({ cancelled: false, current: true, managerIsSessionManager: true })
    // Replacement runtimes get the same managed inputs (ambient project skill/extension sentinels never load).
    expect(g.afterReplacement).toEqual({ defaultModel: "fake-model", skills: ["curated"], activeTools: [] })
  }, 90_000)

  test("shipped default memoryOnlyPolicy: every session file or directory is refused; sessions stay in memory", () => {
    expect(observe().memory).toEqual({ persisted: false, switch: { cancelled: true }, setup: "HPROF_SESSION_REFUSED", stillMemory: true, fresh: "HPROF_SESSION_REFUSED", file: "HPROF_SESSION_REFUSED" })
  }, 90_000)
})
