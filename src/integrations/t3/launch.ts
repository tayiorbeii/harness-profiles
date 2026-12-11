/**
 * `hprof t3-pi PROFILE VARIANT -- PI_ARGV...`: the facade's exec target.
 *
 * Order: parse the literal argv (pure, before any state is read), then consult
 * the current registration for the canonical profile, then act on the role.
 * stdout is reserved for Pi output (the version line, later stock RPC JSONL);
 * every diagnostic is a stderr line.
 *
 * Implemented here: version-only (bound Pi package version; no resolve, apply,
 * lock, auth refresh or Bridge), the unsupported auth-check diagnostic,
 * maintenance refusal, the no-turn inventory/capability roles and the owned
 * offline CLI fork and real sessions (T3's supervision hook prepared first)
 * through the guarded stock-RPC session host (`host.ts`), resolved from the
 * current registration and the caller's cwd. claude-bridge: inventory loads
 * the bound Bridge through Pi's loader; capability and CLI fork never load it;
 * real sessions are refused (BRIDGE_REAL_SESSION_GATE). Ordinary Pi never
 * injects Bridge.
 *
 * A host run resolves with its native status (`native`), not an error: the
 * CLI edge passes a nonzero exit code or signal death through unchanged.
 */
import { Effect, Result } from "effect"
import type { Manifest } from "../../domain/manifest.ts"
import { qualifyLauncher } from "./facade.ts"
import type { NativeOutcome } from "../../launch/lifetime.ts"
import { BRIDGE_REAL_SESSION_GATE } from "./bridge.ts"
import { runT3Host } from "./host.ts"
import { boundPi, piRouteEnabled, registeredManifest } from "./registered.ts"
import { parseT3Invocation, t3Error, type T3Invocation } from "./roles.ts"

/** `stdout` for hprof-answered roles; `native` once a session host ran and was reaped. */
export type T3Outcome = { readonly stdout: string; readonly native?: NativeOutcome }

/** The profile named by a facade must be canonical in the current registration. */
const requireProfile = (manifest: Manifest, profile: string) => {
  if (Object.hasOwn(manifest.data.profiles, profile)) {
    return piRouteEnabled(manifest, profile)
      ? Effect.void
      : Effect.fail(t3Error("T3_PROFILE_AGENT_DISABLED", "profile has an explicit agents restriction without pi"))
  }
  const alias = Object.values(manifest.data.profiles).some((p) => p.aliases?.includes(profile))
  return Effect.fail(alias
    ? t3Error("T3_PROFILE_NOT_CANONICAL", "facades name canonical profiles; prepare the canonical profile facade")
    : t3Error("T3_PROFILE_UNKNOWN", "profile is not in the current registered manifest; prepare facades again"))
}

const PI_REASON: Record<string, string> = {
  "pi-package-unbound": "bind native.pi.package (root and node) for this profile",
  "pi-package-invalid": "the bound Pi package is not the expected Pi package"
}

export const runT3Invocation = Effect.fnUntraced(function*(invocation: T3Invocation, platform: NodeJS.Platform = process.platform, cwd: string = process.cwd()) {
  const { role, profile, variant } = invocation
  if (role.role === "auth-check") {
    // No refresh, no credential read and no write: T3 keeps its fallback diagnostic.
    return yield* t3Error("T3_AUTH_CHECK_UNSUPPORTED", "Pi auth check is not supported through an hprof profile facade; nothing was refreshed or written")
  }
  const { manifest } = yield* registeredManifest()
  yield* requireProfile(manifest, profile)
  const pi = yield* boundPi(manifest, profile)
  if (!pi.ok) return yield* t3Error("T3_PI_UNQUALIFIED", PI_REASON[pi.reason]!)
  if (role.role === "version") return { stdout: `${pi.version}\n` } satisfies T3Outcome
  const launcher = qualifyLauncher(pi.node, platform)
  if (!launcher.ok) {
    return yield* t3Error(launcher.reason === "platform-unqualified" ? "T3_PLATFORM_UNQUALIFIED" : "T3_LAUNCHER_UNQUALIFIED", `T3 launcher not qualified: ${launcher.reason}`)
  }
  // D07: Bridge startup is refused where the policy cannot be enforced (Claude managed policy settings).
  if (variant === "claude-bridge" && role.role === "real") return yield* t3Error("T3_BRIDGE_UNQUALIFIED", BRIDGE_REAL_SESSION_GATE)
  const native = yield* runT3Host(manifest, invocation, pi, cwd)
  return { stdout: "", native } satisfies T3Outcome
})

/** Parse then run; parse failures carry `usage: true` for the CLI edge. */
export const t3Pi = (tail: ReadonlyArray<string>, platform?: NodeJS.Platform) =>
  Effect.gen(function*() {
    const parsed = parseT3Invocation(tail)
    if (Result.isFailure(parsed)) return yield* Effect.fail({ usage: true, error: parsed.failure as unknown })
    return yield* runT3Invocation(parsed.success, platform).pipe(Effect.mapError((error): { usage: boolean; error: unknown } => ({ usage: false, error })))
  })
