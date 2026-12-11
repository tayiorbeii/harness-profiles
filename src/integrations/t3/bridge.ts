/**
 * Claude Bridge readiness and binding for the claude-bridge T3 variant.
 * The host (`host.ts`) selects the declared pi-claude-bridge provider module,
 * checks its metadata here (no module code runs in hprof), and loads it only
 * through Pi's public extension loader via {@link bridgeWrapperSource}, which
 * checks the capability, the named factory and the returned binding identity
 * at load time. Nothing here creates a T3 row.
 *
 * Reviewed SOURCE compatibility, not runtime/provider qualification: a
 * selected Bridge module is accepted only when its package metadata names
 * `pi-claude-bridge` at the exact reviewed candidate version AND its declared
 * Pi extension entry exports `HPROF_BRIDGE_BINDING_VERSION === 1` and a named
 * `createClaudeBridgeExtension` function. Ordinary 0.9.3 (no capability), any
 * other version and any module without the capability are refused; there is
 * no fallback to the default Bridge export, another provider or a guessed
 * model.
 *
 * Binding: the five literal options of the supported factory. The read source
 * is the ordinary Bridge config under the canonical base Pi agent dir, named
 * by path and never opened, copied or linked by hprof; mutable notice/log
 * state goes to a private invocation directory the caller owns. The Pi agent
 * root is not repointed and no CLAUDE_CONFIG_DIR is invented.
 *
 * Known open qualification gate (not solved here): the binding's policy sets
 * Claude SDK `settingSources: []`, which excludes ordinary user/project Claude
 * settings, but Claude managed policy settings cannot be excluded by that
 * option. This module does not sandbox native managed hooks/settings; real
 * identity, denied-tool and managed-policy behavior need later live
 * qualification on the installed environment.
 *
 * Real Bridge sessions stay refused ({@link BRIDGE_REAL_SESSION_GATE}): D07
 * refuses Bridge startup when any path cannot enforce the policy, and the
 * supported binding cannot exclude Claude managed policy settings.
 *
 * `qualifyBridgeModule` additionally evaluates the entry in THIS process
 * (dynamic import); it is a synthetic-test diagnostic, not the host path,
 * because a managed Pi package resolves Bridge's Pi peers only through Pi's
 * own loader.
 */
import { Effect, Result } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { inside, isAbsoluteWithoutTraversal, isSafeResourcePath } from "../../domain/paths.ts"
import { type ModelFlags, t3Error, type T3Error, type T3Variant } from "./roles.ts"

/** The reviewed source-compatibility mapping: exactly one candidate. */
export const SUPPORTED_BRIDGE = Object.freeze({
  packageName: "pi-claude-bridge",
  version: "0.9.4-hprof-t3.1",
  bindingVersion: 1,
  policy: "hprof-t3-v1"
} as const)

export const BRIDGE_PROVIDER_ID = "claude-bridge"
/** The ordinary Bridge global config file name under a Pi agent dir. */
export const BRIDGE_CONFIG_FILE = "claude-bridge.json"

/** Nonsecret identity of a qualified module; per-invocation paths excluded. */
export interface BridgeModuleIdentity {
  readonly packageName: typeof SUPPORTED_BRIDGE.packageName
  readonly version: typeof SUPPORTED_BRIDGE.version
  readonly bindingVersion: typeof SUPPORTED_BRIDGE.bindingVersion
}

/** The supported factory's options: every field but the two paths is a literal. */
export interface BridgeBindingOptions {
  readonly hprofBindingVersion: 1
  readonly globalReadPath: string
  readonly stateDir: string
  readonly projectOverlay: false
  readonly policy: "hprof-t3-v1"
}

/** The extension the supported factory returns: a Pi extension factory carrying its binding identity. */
export type BoundBridgeExtension = ((pi: unknown) => void) & {
  readonly hprofBinding: { readonly hprofBindingVersion: 1; readonly policy: "hprof-t3-v1"; readonly projectOverlay: false }
}

export interface QualifiedBridgeModule {
  readonly identity: BridgeModuleIdentity
  readonly policy: typeof SUPPORTED_BRIDGE.policy
  /** Canonical module root and declared Pi extension entry (real paths). */
  readonly root: string
  readonly entry: string
  readonly createClaudeBridgeExtension: (options: BridgeBindingOptions) => unknown
}

export type BridgeRefusal =
  | "bridge-module-path-invalid"
  | "bridge-module-missing"
  | "bridge-package-invalid"
  | "bridge-version-unreviewed"
  | "bridge-entry-invalid"
  | "bridge-module-unloadable"
  | "bridge-binding-capability-missing"
  | "bridge-binding-version-unsupported"
  | "bridge-factory-missing"
  | "bridge-binding-refused"

const MESSAGES: Record<BridgeRefusal, string> = {
  "bridge-module-path-invalid": "the selected Claude Bridge module path must be absolute without traversal",
  "bridge-module-missing": "the selected Claude Bridge module is not a readable directory",
  "bridge-package-invalid": "the selected module's package.json is not a pi-claude-bridge package",
  "bridge-version-unreviewed": `the selected Claude Bridge version is not the reviewed binding candidate ${SUPPORTED_BRIDGE.version}`,
  "bridge-entry-invalid": "the selected Claude Bridge package must declare exactly one Pi extension entry, a regular file inside the module",
  "bridge-module-unloadable": "the selected Claude Bridge entry could not be loaded",
  "bridge-binding-capability-missing": "the selected Claude Bridge module does not export HPROF_BRIDGE_BINDING_VERSION",
  "bridge-binding-version-unsupported": "the selected Claude Bridge module's HPROF_BRIDGE_BINDING_VERSION is not 1",
  "bridge-factory-missing": "the selected Claude Bridge module does not export a createClaudeBridgeExtension function",
  "bridge-binding-refused": "the Claude Bridge factory refused the hprof binding"
}

/** One bounded T3 error per refusal; never quotes paths, metadata values or module output. */
export const bridgeRefusal = (reason: BridgeRefusal, detail?: string): T3Error =>
  t3Error("T3_BRIDGE_UNQUALIFIED", `${MESSAGES[reason]} (${reason})${detail ? `: ${detail}` : ""}; no other provider, module or model was substituted and the ordinary pi variant is unaffected`)

const fail = (reason: BridgeRefusal, detail?: string) => Effect.fail(bridgeRefusal(reason, detail))

/** Read the selected module's package metadata and declared extension entry (no module code runs). */
const inspectPackage = (root: string): Effect.Effect<{ readonly root: string; readonly entry: string }, T3Error> =>
  Effect.gen(function*() {
    if (!isAbsoluteWithoutTraversal(root)) return yield* fail("bridge-module-path-invalid")
    let realRoot: string
    try {
      realRoot = fs.realpathSync(root)
      if (!fs.statSync(realRoot).isDirectory()) return yield* fail("bridge-module-missing")
    } catch {
      return yield* fail("bridge-module-missing")
    }
    let meta: any
    try {
      meta = JSON.parse(fs.readFileSync(path.join(realRoot, "package.json"), "utf8"))
    } catch {
      return yield* fail("bridge-package-invalid")
    }
    if (meta === null || typeof meta !== "object" || meta.name !== SUPPORTED_BRIDGE.packageName || typeof meta.version !== "string") {
      return yield* fail("bridge-package-invalid")
    }
    if (meta.version !== SUPPORTED_BRIDGE.version) {
      const shown = /^[0-9A-Za-z.+-]{1,64}$/.test(meta.version) ? `found ${meta.version}` : undefined
      return yield* fail("bridge-version-unreviewed", shown)
    }
    // The package's own Pi extension declaration is the module-resolution seam; no default path is guessed.
    const declared = meta.pi?.extensions
    if (!Array.isArray(declared) || declared.length !== 1 || typeof declared[0] !== "string") return yield* fail("bridge-entry-invalid")
    const relative = declared[0].replace(/^\.\//, "")
    if (!isSafeResourcePath(relative)) return yield* fail("bridge-entry-invalid")
    let entry: string
    try {
      entry = fs.realpathSync(path.join(realRoot, relative))
      if (!inside(realRoot, entry) || !fs.statSync(entry).isFile()) return yield* fail("bridge-entry-invalid")
    } catch {
      return yield* fail("bridge-entry-invalid")
    }
    return { root: realRoot, entry }
  })

/** Exports of an evaluated entry that carry the supported binding capability. */
export const bindingCapability = (exports: unknown): Result.Result<QualifiedBridgeModule["createClaudeBridgeExtension"], T3Error> => {
  const record = (exports ?? {}) as Record<string, unknown>
  if (!("HPROF_BRIDGE_BINDING_VERSION" in record) || record.HPROF_BRIDGE_BINDING_VERSION === undefined) {
    return Result.fail(bridgeRefusal("bridge-binding-capability-missing"))
  }
  if (record.HPROF_BRIDGE_BINDING_VERSION !== SUPPORTED_BRIDGE.bindingVersion) return Result.fail(bridgeRefusal("bridge-binding-version-unsupported"))
  if (typeof record.createClaudeBridgeExtension !== "function") return Result.fail(bridgeRefusal("bridge-factory-missing"))
  return Result.succeed(record.createClaudeBridgeExtension as QualifiedBridgeModule["createClaudeBridgeExtension"])
}

/** A declared module whose metadata passed; its exports are checked only by the loading wrapper. */
export interface BridgeModuleSource {
  readonly identity: BridgeModuleIdentity
  readonly policy: typeof SUPPORTED_BRIDGE.policy
  readonly root: string
  readonly entry: string
}

/** Metadata-only qualification (package name, reviewed version, declared entry): runs no module code. */
export const inspectBridgeModule = (root: string): Effect.Effect<BridgeModuleSource, T3Error> =>
  inspectPackage(root).pipe(Effect.map((located) => ({
    identity: { packageName: SUPPORTED_BRIDGE.packageName, version: SUPPORTED_BRIDGE.version, bindingVersion: SUPPORTED_BRIDGE.bindingVersion },
    policy: SUPPORTED_BRIDGE.policy,
    root: located.root,
    entry: located.entry
  } satisfies BridgeModuleSource)))

/** Whether a declared provider module path is a pi-claude-bridge package (reads its package name only). */
export const isBridgePackage = (modulePath: string): boolean => {
  try {
    return JSON.parse(fs.readFileSync(path.join(modulePath, "package.json"), "utf8"))?.name === SUPPORTED_BRIDGE.packageName
  } catch {
    return false
  }
}

/**
 * Qualify a selected Bridge module root against the reviewed source mapping:
 * metadata first (no code runs for a wrong package/version/entry), then the
 * entry's exported capability. Success is source compatibility only.
 */
export const qualifyBridgeModule = (root: string): Effect.Effect<QualifiedBridgeModule, T3Error> =>
  Effect.gen(function*() {
    const located = yield* inspectPackage(root)
    const exports = yield* Effect.tryPromise({
      try: () => import(located.entry) as Promise<unknown>,
      catch: () => bridgeRefusal("bridge-module-unloadable")
    })
    const factory = yield* Effect.fromResult(bindingCapability(exports))
    return {
      identity: { packageName: SUPPORTED_BRIDGE.packageName, version: SUPPORTED_BRIDGE.version, bindingVersion: SUPPORTED_BRIDGE.bindingVersion },
      policy: SUPPORTED_BRIDGE.policy,
      root: located.root,
      entry: located.entry,
      createClaudeBridgeExtension: factory
    } satisfies QualifiedBridgeModule
  })

/**
 * The five literal options: the ordinary Bridge config under the canonical
 * base agent dir (read-only, named not opened) and the caller's existing
 * private invocation state dir. The factory itself validates the state dir.
 */
export const bridgeBindingOptions = (input: { readonly baseAgentDir: string; readonly stateDir: string }): Result.Result<BridgeBindingOptions, T3Error> => {
  for (const value of [input.baseAgentDir, input.stateDir]) {
    if (typeof value !== "string" || !isAbsoluteWithoutTraversal(value) || path.normalize(value) !== value || (value.length > 1 && value.endsWith(path.sep))) {
      return Result.fail(bridgeRefusal("bridge-binding-refused", "base agent dir and state dir must be absolute normalized paths"))
    }
  }
  return Result.succeed(Object.freeze({
    hprofBindingVersion: 1,
    globalReadPath: path.join(input.baseAgentDir, BRIDGE_CONFIG_FILE),
    stateDir: input.stateDir,
    projectOverlay: false,
    policy: SUPPORTED_BRIDGE.policy
  }) satisfies BridgeBindingOptions)
}

const BRIDGE_MESSAGE = /^claude-bridge: invalid hprof binding: [a-zA-Z]+ [a-z ,'-]+$/

/**
 * Produce the actual bound extension from a qualified module and the five
 * options. The returned extension must report the expected binding identity.
 * Bridge's own validation messages are bounded and value-free; anything else
 * is withheld.
 */
export const bindBridge = (module: QualifiedBridgeModule, options: BridgeBindingOptions): Result.Result<BoundBridgeExtension, T3Error> => {
  let extension: unknown
  try {
    extension = module.createClaudeBridgeExtension(options)
  } catch (error) {
    const message = error instanceof Error && BRIDGE_MESSAGE.test(error.message) ? error.message : undefined
    return Result.fail(bridgeRefusal("bridge-binding-refused", message))
  }
  const identity = typeof extension === "function" ? (extension as Partial<BoundBridgeExtension>).hprofBinding : undefined
  if (
    identity?.hprofBindingVersion !== SUPPORTED_BRIDGE.bindingVersion || identity.policy !== SUPPORTED_BRIDGE.policy ||
    identity.projectOverlay !== false
  ) {
    return Result.fail(bridgeRefusal("bridge-binding-refused", "the factory did not return an extension with the expected binding identity"))
  }
  return Result.succeed(extension as BoundBridgeExtension)
}

/**
 * Source of a public loading wrapper for Pi's supported extension-path
 * loader: it imports the qualified entry by its real path (Pi's loader
 * resolves Bridge's Pi peers to the host's own packages), checks the
 * capability and named factory, calls it with the literal options and
 * default-exports the extension only when it carries the expected binding
 * identity. Any failure is an extension load error: the host stops before a
 * session starts. Paths only; no config, token or environment value.
 */
export const bridgeWrapperSource = (module: Pick<BridgeModuleSource, "identity" | "entry">, options: BridgeBindingOptions): string => {
  const literal = JSON.stringify({
    hprofBindingVersion: options.hprofBindingVersion,
    globalReadPath: options.globalReadPath,
    stateDir: options.stateDir,
    projectOverlay: options.projectOverlay,
    policy: options.policy
  })
  return [
    `// Generated by hprof: Claude Bridge ${module.identity.version} binding (hprof-t3-v1). Do not edit.`,
    `import * as bridge from ${JSON.stringify(module.entry)};`,
    `if (bridge.HPROF_BRIDGE_BINDING_VERSION !== 1 || typeof bridge.createClaudeBridgeExtension !== "function") {`,
    `  throw new Error("hprof: the selected Claude Bridge module lacks the supported binding capability");`,
    `}`,
    `const extension = bridge.createClaudeBridgeExtension(${literal});`,
    `const binding = typeof extension === "function" ? extension.hprofBinding : undefined;`,
    `if (!binding || binding.hprofBindingVersion !== 1 || binding.policy !== "hprof-t3-v1" || binding.projectOverlay !== false) {`,
    `  throw new Error("hprof: the Claude Bridge factory did not return the expected hprof binding");`,
    `}`,
    `export default extension;`,
    ``
  ].join("\n")
}

/**
 * Why a claude-bridge REAL session is refused (D07): the hprof-t3-v1 policy excludes ambient Claude
 * settings and hooks, but Claude managed policy settings apply whatever the supported binding's
 * `settingSources: []` says, and hprof never inspects them. External dependency, not a hprof
 * setting: a supported Agent SDK/Bridge control that excludes (or reliably reports) managed policy
 * settings, or a separately reviewed policy decision for them, then live qualification.
 */
export const BRIDGE_REAL_SESSION_GATE =
  "Claude Bridge real sessions are not qualified: policy hprof-t3-v1 must exclude ambient Claude settings and hooks, " +
  "but Claude managed policy settings apply regardless of the binding's settingSources: [] and no supported Agent SDK/Bridge control excludes them " +
  "(external dependency; live identity/denied-tool qualification is also pending). No Claude process was started, no session was opened " +
  "and no other provider or model was substituted; the ordinary pi variant is unaffected"

/** Whether a role/variant loads Bridge at all. Never for the ordinary variant or extension-disabled roles. */
export type BridgeUse =
  | { readonly load: true }
  | { readonly load: false; readonly reason: "ordinary-variant" | "extensions-disabled" }

export const bridgeUse = (variant: T3Variant, providerModules: boolean): BridgeUse =>
  variant !== "claude-bridge" ? { load: false, reason: "ordinary-variant" } : !providerModules ? { load: false, reason: "extensions-disabled" } : { load: true }

/** An explicit model selection names the claude-bridge provider (flag or `provider/model`). */
export const selectsBridge = (selection: ModelFlags): boolean =>
  selection.provider === BRIDGE_PROVIDER_ID || (selection.provider === undefined && selection.model?.startsWith(`${BRIDGE_PROVIDER_ID}/`) === true)

/**
 * Respect an explicit claude-bridge selection without substitution: where
 * Bridge is not loaded it is refused; otherwise the selection passes through
 * unchanged (no model is ever filled in).
 */
export const bridgeSelection = (selection: ModelFlags, use: BridgeUse): Result.Result<ModelFlags, T3Error> =>
  !use.load && selectsBridge(selection)
    ? Result.fail(t3Error("T3_BRIDGE_UNQUALIFIED", `the claude-bridge provider is not available here (${use.reason}); no other provider or model was substituted`))
    : Result.succeed(selection)
