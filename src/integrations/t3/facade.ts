/**
 * Stable profile/variant facades for T3's existing Pi driver.
 *
 * A facade is a small Node script at `STATE_ROOT/integrations/t3/bin/PROFILE--VARIANT`
 * that exec-replaces itself (`process.execve`, same PID and process group, no
 * shell) with hprof's literal self-invocation:
 * `<hprof> t3-pi PROFILE VARIANT -- <T3's Pi argv verbatim>`.
 * A missing or non-executable target is a bounded failure (exit 126): Node 24
 * aborts the process if execve itself fails, so the target is checked first
 * (a removal racing that check still aborts; there is never a shell fallback).
 * It binds only the canonical profile/variant and that self-invocation; never
 * a manifest snapshot, selected paths, model ids, discovery flags or secrets.
 * hprof re-reads the registration on each launch.
 *
 * Ownership: the second line carries a canonical header naming the format
 * version, profile/variant and the digest of every other byte (the executable
 * shebang and the body). A file whose exact header and digest match is
 * hprof-owned (replaceable when stale); anything else at the path, including a
 * user-edited facade, is a collision that preparation refuses to touch.
 */
import { spawnSync } from "node:child_process"
import * as path from "node:path"
import { digest } from "../../domain/paths.ts"
import type { SelfInvocation } from "../../cli/selfInvocation.ts"
import type { T3Variant } from "./roles.ts"

export const FACADE_KIND = "hprof-t3-facade"
/** 2: the digest also covers the shebang line. */
export const FACADE_VERSION = 2
export const FACADE_MODE = 0o755
const HEADER_PREFIX = `// ${FACADE_KIND} `
const sealedDigest = (shebang: string, body: string) => digest({ shebang, body })
const headerLine = (profile: string, variant: T3Variant, sealed: string) =>
  `${HEADER_PREFIX}${JSON.stringify({ kind: FACADE_KIND, version: FACADE_VERSION, profile, variant, digest: sealed })}`

/** Launcher environments this release qualifies (specification §1). */
export const QUALIFIED_PLATFORMS: ReadonlyArray<NodeJS.Platform> = ["darwin"]
export const QUALIFIED_NODE_MAJOR = 24

export const facadeDirectory = (stateRoot: string) => path.join(stateRoot, "integrations", "t3", "bin")
export const facadeName = (profile: string, variant: T3Variant) => `${profile}--${variant}`
export const facadePath = (stateRoot: string, profile: string, variant: T3Variant) =>
  path.join(facadeDirectory(stateRoot), facadeName(profile, variant))

export interface FacadeTarget {
  /** Absolute Node 24 interpreter named in the shebang. */
  readonly node: string
  readonly self: SelfInvocation
  readonly profile: string
  readonly variant: T3Variant
}

/** Pure: exact facade bytes. Deterministic for equal inputs. */
export const facadeContent = (target: FacadeTarget): string => {
  const exec = { executable: target.self.executable, args: [...target.self.args, "t3-pi", target.profile, target.variant, "--"] }
  const body = [
    "// Generated and owned by hprof t3-pi-prepare. Do not edit; preview and apply preparation again instead.",
    "\"use strict\";",
    `const target = ${JSON.stringify(exec)};`,
    "if (typeof process.execve !== \"function\") {",
    "  process.stderr.write(\"hprof: error[T3_LAUNCHER_UNQUALIFIED]: this Node lacks process.execve; preview hprof t3-pi-prepare again\\n\");",
    "  process.exit(78);",
    "}",
    // Node 24 aborts the process when execve itself fails, so check the target first.
    "const fs = require(\"node:fs\");",
    "try {",
    "  if (!fs.statSync(target.executable).isFile()) throw Object.assign(new Error(\"not a file\"), { code: \"ENOTFILE\" });",
    "  fs.accessSync(target.executable, fs.constants.X_OK);",
    "} catch (error) {",
    "  process.stderr.write(`hprof: error[T3_LAUNCHER_EXEC_FAILED]: ${error && typeof error.code === \"string\" ? error.code : \"target unavailable\"}\\n`);",
    "  process.exit(126);",
    "}",
    "process.execve(target.executable, [target.executable, ...target.args, ...process.argv.slice(2)], process.env);",
    ""
  ].join("\n")
  const shebang = `#!${target.node}`
  return `${shebang}\n${headerLine(target.profile, target.variant, sealedDigest(shebang, body))}\n${body}`
}

export type FacadeOwnership =
  | { readonly kind: "absent" }
  | { readonly kind: "owned"; readonly content: string; readonly mode: number }
  | { readonly kind: "edited" }
  | { readonly kind: "foreign" }

/** Pure: classify the bytes found at a facade path (`lstat` type already known to be a regular file). */
export const classifyFacade = (content: string, mode: number, profile: string, variant: T3Variant): FacadeOwnership => {
  const lines = content.split("\n")
  const shebang = lines[0]
  const found = lines[1]
  if (shebang === undefined || !shebang.startsWith("#!") || found === undefined || !found.startsWith(HEADER_PREFIX)) return { kind: "foreign" }
  let header: any
  try {
    header = JSON.parse(found.slice(HEADER_PREFIX.length))
  } catch {
    return { kind: "foreign" }
  }
  if (header?.kind !== FACADE_KIND || header.profile !== profile || header.variant !== variant) return { kind: "foreign" }
  // An unrecognized format version cannot be verified as hprof-owned.
  if (header.version !== FACADE_VERSION) return { kind: "foreign" }
  const sealed = sealedDigest(shebang, lines.slice(2).join("\n"))
  return found === headerLine(profile, variant, sealed) ? { kind: "owned", content, mode: mode & 0o777 } : { kind: "edited" }
}

/** Facade-launcher qualification: platform, Node major and exec-replacement availability. */
export type LauncherReadiness = { readonly ok: true; readonly node: string; readonly version: string } | {
  readonly ok: false
  readonly reason: "platform-unqualified" | "launcher-node-unbound" | "launcher-node-path-unsupported" | "launcher-node-unavailable" | "launcher-node-version" | "launcher-exec-unavailable"
}

/**
 * Run the bound Node once (no shell, empty environment) and require Node 24
 * with `process.execve`. Refusal is the fallback; there is no shell launcher.
 */
export const qualifyLauncher = (node: string | undefined, platform: NodeJS.Platform = process.platform): LauncherReadiness => {
  if (!QUALIFIED_PLATFORMS.includes(platform)) return { ok: false, reason: "platform-unqualified" }
  if (node === undefined) return { ok: false, reason: "launcher-node-unbound" }
  // A shebang line is split on whitespace and has a short length limit.
  if (!path.isAbsolute(node) || /[\s\x00-\x1f]/.test(node) || node.length > 200) return { ok: false, reason: "launcher-node-path-unsupported" }
  const probe = spawnSync(node, ["-e", "process.stdout.write(JSON.stringify({ version: process.versions.node, execve: typeof process.execve }))"], {
    env: {}, encoding: "utf8", timeout: 10_000, shell: false, stdio: ["ignore", "pipe", "ignore"]
  })
  if (probe.error || probe.status !== 0) return { ok: false, reason: "launcher-node-unavailable" }
  let facts: { version?: unknown; execve?: unknown }
  try {
    facts = JSON.parse(probe.stdout)
  } catch {
    return { ok: false, reason: "launcher-node-unavailable" }
  }
  const version = typeof facts.version === "string" ? facts.version : ""
  const major = Number(version.split(".")[0])
  if (!Number.isInteger(major) || major < QUALIFIED_NODE_MAJOR) return { ok: false, reason: "launcher-node-version" }
  if (facts.execve !== "function") return { ok: false, reason: "launcher-exec-unavailable" }
  return { ok: true, node, version }
}
