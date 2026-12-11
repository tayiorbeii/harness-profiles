// Claude Bridge readiness/binding inputs (source-level A24/A27 inputs, not host wiring or runtime
// qualification). Synthetic module packages in scratch dirs, plus the actual isolated candidate
// source when present (import and factory call only: no Pi host, Claude Code process, provider
// turn, network, private config or installed Bridge). Each scratch module lives in its own new
// directory so module caching cannot mask a variant.
import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  bindBridge,
  bridgeBindingOptions,
  bridgeSelection,
  bridgeUse,
  bridgeWrapperSource,
  qualifyBridgeModule,
  SUPPORTED_BRIDGE
} from "../../src/integrations/t3/bridge.ts"

const CANDIDATE = process.env.HPROF_BRIDGE_CANDIDATE
const candidateVersion = (() => {
  if (!CANDIDATE) return undefined
  try { return JSON.parse(fs.readFileSync(path.join(CANDIDATE, "package.json"), "utf8")).version as string } catch { return undefined }
})()
const candidateAvailable = Boolean(CANDIDATE) && candidateVersion === SUPPORTED_BRIDGE.version && fs.existsSync(path.join(CANDIDATE!, "node_modules"))

// Host-absolute, normalized paths (a drive-rooted path on Windows); never created or opened.
const hostAbsolute = (...parts: Array<string>) => path.resolve(path.sep, ...parts)
const BASE_AGENT = hostAbsolute("base", "agent")
const INVOCATION_BRIDGE = hostAbsolute("invocation", "bridge")
const PRIVATE_STATE = hostAbsolute("private", "state")

const scratch: Array<string> = []
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })
const tmp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-bridge-")))
  scratch.push(dir)
  return dir
}

interface ModuleSpec {
  readonly name?: string
  readonly version?: string
  readonly extensions?: unknown
  readonly source?: string
}

/** A scratch Bridge-shaped package; `source` is its declared entry's code. */
const bridgeModule = (spec: ModuleSpec = {}) => {
  const root = path.join(tmp(), "pi-claude-bridge")
  fs.mkdirSync(path.join(root, "src"), { recursive: true })
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: spec.name ?? "pi-claude-bridge",
    version: spec.version ?? SUPPORTED_BRIDGE.version,
    pi: { extensions: spec.extensions ?? ["./src/index.ts"] }
  }))
  fs.writeFileSync(path.join(root, "src", "index.ts"), spec.source ?? "export default function () {}\n")
  return root
}

/** Records the options it receives and returns an extension carrying the binding identity. */
const recordingFactory = (key: string) => `
export const HPROF_BRIDGE_BINDING_VERSION = 1;
export function createClaudeBridgeExtension(options) {
  globalThis[${JSON.stringify(key)}] = options;
  const extension = () => {};
  Object.defineProperty(extension, "hprofBinding", { value: { hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false }, enumerable: true });
  return Object.freeze(extension);
}
export default function () { throw new Error("default export must never be used by the binding"); }
`

const outcome = <A>(effect: Effect.Effect<A, any>) =>
  Effect.runPromise(Effect.match(effect, { onFailure: (error) => ({ error }), onSuccess: (value) => ({ value }) })) as Promise<{ value?: A; error?: any }>

const refusalOf = async (root: string) => {
  const result = await outcome(qualifyBridgeModule(root))
  expect(result.value).toBeUndefined()
  expect(result.error._tag).toBe("T3Error")
  expect(result.error.code).toBe("T3_BRIDGE_UNQUALIFIED")
  return (result.error.message as string).match(/\((bridge-[a-z-]+)\)/)?.[1]
}

const privateDir = (parent: string, name = "bridge-state") => {
  const dir = path.join(parent, name)
  fs.mkdirSync(dir, { mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  return dir
}

describe("Bridge module readiness: reviewed version AND binding capability", () => {
  test("ordinary 0.9.3 is refused before its code runs, even when its entry exports the capability", async () => {
    const marker = path.join(tmp(), "evaluated")
    const root = bridgeModule({
      version: "0.9.3",
      source: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "1");\n${recordingFactory("unused")}`
    })
    expect(await refusalOf(root)).toBe("bridge-version-unreviewed")
    expect(fs.existsSync(marker)).toBe(false)
  })

  test("any other version is refused: no range, prefix or newer-version acceptance", async () => {
    for (const version of ["0.9.4", "0.9.4-hprof-t3.2", "0.9.5", "1.0.0", "0.9.4-hprof-t3.1 "]) {
      expect(await refusalOf(bridgeModule({ version, source: recordingFactory("unused") }))).toBe("bridge-version-unreviewed")
    }
  })

  test("candidate version without the capability, or with the wrong one, is refused", async () => {
    expect(await refusalOf(bridgeModule())).toBe("bridge-binding-capability-missing")
    expect(await refusalOf(bridgeModule({ source: "export function createClaudeBridgeExtension() {}\n" }))).toBe("bridge-binding-capability-missing")
    expect(await refusalOf(bridgeModule({ source: "export const HPROF_BRIDGE_BINDING_VERSION = 2;\nexport function createClaudeBridgeExtension() {}\n" }))).toBe("bridge-binding-version-unsupported")
    expect(await refusalOf(bridgeModule({ source: "export const HPROF_BRIDGE_BINDING_VERSION = \"1\";\nexport function createClaudeBridgeExtension() {}\n" }))).toBe("bridge-binding-version-unsupported")
  })

  test("capability without a named factory function is refused; a default export never substitutes", async () => {
    expect(await refusalOf(bridgeModule({ source: "export const HPROF_BRIDGE_BINDING_VERSION = 1;\nexport default function () {}\n" }))).toBe("bridge-factory-missing")
    expect(await refusalOf(bridgeModule({ source: "export const HPROF_BRIDGE_BINDING_VERSION = 1;\nexport const createClaudeBridgeExtension = {};\n" }))).toBe("bridge-factory-missing")
  })

  test("wrong package, missing module, relative path and invalid declared entries are refused", async () => {
    expect(await refusalOf(bridgeModule({ name: "other-bridge", source: recordingFactory("unused") }))).toBe("bridge-package-invalid")
    expect(await refusalOf(path.join(tmp(), "absent"))).toBe("bridge-module-missing")
    expect(await refusalOf("relative/pi-claude-bridge")).toBe("bridge-module-path-invalid")
    expect(await refusalOf(bridgeModule({ extensions: ["./src/index.ts", "./src/other.ts"] }))).toBe("bridge-entry-invalid")
    expect(await refusalOf(bridgeModule({ extensions: [] }))).toBe("bridge-entry-invalid")
    expect(await refusalOf(bridgeModule({ extensions: ["../outside.ts"] }))).toBe("bridge-entry-invalid")
    // A declared entry that links outside the module root is not the module.
    const outside = path.join(tmp(), "outside.ts")
    fs.writeFileSync(outside, recordingFactory("unused"))
    const root = bridgeModule({ extensions: ["./src/linked.ts"] })
    fs.symlinkSync(outside, path.join(root, "src", "linked.ts"))
    expect(await refusalOf(root)).toBe("bridge-entry-invalid")
  })

  test("an entry that throws on load is refused without quoting its error", async () => {
    const result = await outcome(qualifyBridgeModule(bridgeModule({ source: "throw new Error(\"secret-canary-value\");\n" })))
    expect(result.error.message).toContain("bridge-module-unloadable")
    expect(result.error.message).not.toContain("secret-canary-value")
  })
})

describe("Bridge binding: exact five literal options to the named factory", () => {
  test("options derive the ordinary read source under the base agent dir and never open it", () => {
    const base = path.join(tmp(), "base-agent-not-created")
    const options = Result.getOrThrow(bridgeBindingOptions({ baseAgentDir: base, stateDir: PRIVATE_STATE }))
    expect(options).toEqual({ hprofBindingVersion: 1, globalReadPath: path.join(base, "claude-bridge.json"), stateDir: PRIVATE_STATE, projectOverlay: false, policy: "hprof-t3-v1" })
    expect(Object.isFrozen(options)).toBe(true)
    expect(fs.existsSync(base)).toBe(false)
    for (const bad of [{ baseAgentDir: "relative", stateDir: "/s" }, { baseAgentDir: "/a/../b", stateDir: "/s" }, { baseAgentDir: "/a", stateDir: "/s/" }, { baseAgentDir: "/a//b", stateDir: "/s" }]) {
      expect(Result.isFailure(bridgeBindingOptions(bad))).toBe(true)
    }
  })

  test("the qualified named factory receives exactly the five options and yields an identity-bearing extension", async () => {
    const key = `hprof-bridge-options-${process.pid}-a`
    const qualified = (await outcome(qualifyBridgeModule(bridgeModule({ source: recordingFactory(key) })))).value!
    expect(qualified.identity).toEqual({ packageName: "pi-claude-bridge", version: "0.9.4-hprof-t3.1", bindingVersion: 1 })
    expect(qualified.policy).toBe("hprof-t3-v1")
    const options = Result.getOrThrow(bridgeBindingOptions({ baseAgentDir: BASE_AGENT, stateDir: INVOCATION_BRIDGE }))
    const extension = Result.getOrThrow(bindBridge(qualified, options))
    const received = (globalThis as any)[key]
    expect(received).toBe(options)
    expect(Object.keys(received).sort()).toEqual(["globalReadPath", "hprofBindingVersion", "policy", "projectOverlay", "stateDir"])
    expect(extension.hprofBinding).toEqual({ hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false })
  })

  test("a factory result without the expected identity, or a throwing factory, is refused; foreign messages are withheld", async () => {
    const options = Result.getOrThrow(bridgeBindingOptions({ baseAgentDir: BASE_AGENT, stateDir: INVOCATION_BRIDGE }))
    const noIdentity = (await outcome(qualifyBridgeModule(bridgeModule({ source: "export const HPROF_BRIDGE_BINDING_VERSION = 1;\nexport function createClaudeBridgeExtension() { return () => {}; }\n" })))).value!
    expect(Result.isFailure(bindBridge(noIdentity, options))).toBe(true)
    const throwing = (await outcome(qualifyBridgeModule(bridgeModule({ source: "export const HPROF_BRIDGE_BINDING_VERSION = 1;\nexport function createClaudeBridgeExtension(o) { throw new Error(\"leaked \" + o.stateDir); }\n" })))).value!
    const refused = bindBridge(throwing, options)
    expect(Result.isFailure(refused) && refused.failure.message).toContain("bridge-binding-refused")
    expect(Result.isFailure(refused) && refused.failure.message).not.toContain(INVOCATION_BRIDGE)
  })

  test("the generated loading wrapper re-checks the capability and default-exports the bound extension", async () => {
    const key = `hprof-bridge-options-${process.pid}-b`
    const qualified = (await outcome(qualifyBridgeModule(bridgeModule({ source: recordingFactory(key) })))).value!
    const options = Result.getOrThrow(bridgeBindingOptions({ baseAgentDir: BASE_AGENT, stateDir: INVOCATION_BRIDGE }))
    const wrapper = path.join(tmp(), "bridge-binding.ts")
    fs.writeFileSync(wrapper, bridgeWrapperSource(qualified, options))
    const loaded = await import(wrapper)
    expect(typeof loaded.default).toBe("function")
    expect(loaded.default.hprofBinding).toEqual({ hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false })
    expect((globalThis as any)[key]).toEqual({ ...options })
    // An entry that lost the capability after qualification (swapped module) fails at load.
    const dir = tmp()
    const swappedEntry = path.join(dir, "index.ts")
    fs.writeFileSync(swappedEntry, "export default function () {}\n")
    const swapped = path.join(dir, "bridge-binding.ts")
    fs.writeFileSync(swapped, bridgeWrapperSource({ ...qualified, entry: swappedEntry }, options))
    await expect(import(swapped)).rejects.toThrow("lacks the supported binding capability")
  })
})

describe.if(candidateAvailable)("actual isolated Bridge candidate source (import + factory only)", () => {
  test("qualifies at the candidate version and binds read-only synthetic source with private state", async () => {
    const qualified = (await outcome(qualifyBridgeModule(CANDIDATE!))).value!
    expect(qualified.identity.version).toBe("0.9.4-hprof-t3.1")
    expect(qualified.entry).toBe(fs.realpathSync(path.join(CANDIDATE!, "src", "index.ts")))
    const dir = tmp()
    const base = path.join(dir, "base-agent")
    fs.mkdirSync(base)
    const source = path.join(base, "claude-bridge.json")
    const bytes = "{\"provider\":{}}\n"
    fs.writeFileSync(source, bytes)
    fs.chmodSync(source, 0o400)
    const before = fs.statSync(source)
    const stateDir = privateDir(dir)
    const options = Result.getOrThrow(bridgeBindingOptions({ baseAgentDir: base, stateDir }))
    const extension = Result.getOrThrow(bindBridge(qualified, options))
    expect(extension.hprofBinding).toEqual({ hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false })
    expect(fs.readFileSync(source, "utf8")).toBe(bytes)
    expect(fs.statSync(source).mtimeMs).toBe(before.mtimeMs)
    expect(fs.readdirSync(stateDir)).toEqual([])
    // The wrapper resolves the same actual module through Pi-loader-style default export.
    const wrapper = path.join(dir, "bridge-binding.ts")
    fs.writeFileSync(wrapper, bridgeWrapperSource(qualified, options))
    expect((await import(wrapper)).default.hprofBinding).toEqual({ hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false })
  })

  test("the actual factory's own validation refuses a non-private state dir with a bounded message", async () => {
    const qualified = (await outcome(qualifyBridgeModule(CANDIDATE!))).value!
    const dir = tmp()
    const open = path.join(dir, "open-state")
    fs.mkdirSync(open)
    fs.chmodSync(open, 0o755)
    const refused = bindBridge(qualified, Result.getOrThrow(bridgeBindingOptions({ baseAgentDir: path.join(dir, "base"), stateDir: open })))
    expect(Result.isFailure(refused) && refused.failure.message).toContain("stateDir must not be accessible to group or others")
    expect(Result.isFailure(refused) && refused.failure.message).not.toContain(open)
  })

  test("the same capability-bearing source under the ordinary 0.9.3 version is still refused", async () => {
    const root = bridgeModule({ version: "0.9.3", source: `export * from ${JSON.stringify(path.join(CANDIDATE!, "src", "index.ts"))};\n` })
    expect(await refusalOf(root)).toBe("bridge-version-unreviewed")
  })
})

describe("ordinary variant and extension-disabled roles never use Bridge", () => {
  test("only claude-bridge with provider modules loads Bridge", () => {
    expect(bridgeUse("pi", true)).toEqual({ load: false, reason: "ordinary-variant" })
    expect(bridgeUse("pi", false)).toEqual({ load: false, reason: "ordinary-variant" })
    expect(bridgeUse("claude-bridge", false)).toEqual({ load: false, reason: "extensions-disabled" })
    expect(bridgeUse("claude-bridge", true)).toEqual({ load: true })
  })

  test("an explicit claude-bridge selection is refused where Bridge is absent, never substituted", () => {
    for (const use of [bridgeUse("pi", true), bridgeUse("claude-bridge", false)]) {
      for (const selection of [{ model: "claude-opus-5-5", provider: "claude-bridge" }, { model: "claude-bridge/claude-opus-5-5" }]) {
        const result = bridgeSelection(selection, use)
        expect(Result.isFailure(result) && result.failure.code).toBe("T3_BRIDGE_UNQUALIFIED")
        expect(Result.isFailure(result) && result.failure.message).toContain("no other provider or model was substituted")
      }
      const ordinary = { model: "gpt-x", provider: "openai" }
      expect(Result.getOrThrow(bridgeSelection(ordinary, use))).toBe(ordinary)
    }
  })

  test("where Bridge loads, selections pass through unchanged and no model is filled in", () => {
    const loaded = bridgeUse("claude-bridge", true)
    const none = {}
    expect(Result.getOrThrow(bridgeSelection(none, loaded))).toBe(none)
    expect(none).toEqual({})
    const explicit = { model: "claude-opus-5-5", provider: "claude-bridge" }
    expect(Result.getOrThrow(bridgeSelection(explicit, loaded))).toBe(explicit)
  })
})
