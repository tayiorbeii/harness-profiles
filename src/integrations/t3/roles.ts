/**
 * Adapter-only argv contract for `hprof t3-pi PROFILE VARIANT -- PI_ARGV...`.
 *
 * T3 Code (pinned shipped provider contract, see specification §3) starts a
 * profile/variant facade exactly like the stock `pi` binary. With empty
 * `launchArgs` its invocations are, in this order of tokens:
 *
 * - version:    `--version`
 * - auth check: `auth check --provider NAME --json --no-refresh`
 * - inventory:  `--mode rpc --no-session [--no-approve] --offline`
 * - capability: `--mode rpc --no-session --offline --no-extensions --no-tools`
 * - real:       `--mode rpc [--session FILE] --extension HOOK`
 * - fork:       `--mode rpc --offline --no-extensions --no-tools --fork SOURCE`
 *
 * This parser accepts those roles (plus bounded model/provider/thinking and,
 * for real sessions, tool selection) and refuses everything else before any
 * state is read. It is deliberately separate from the ordinary curated
 * forwarded-argument allowlists in `launch/invocation.ts`, which stay as they
 * are. Messages name flags and roles only, never the values supplied.
 */
import { Result, Schema } from "effect"
import { ThinkingLevels } from "../../domain/manifest.ts"
import { isAbsoluteWithoutTraversal, isIdentifier, isSingleLineText } from "../../domain/paths.ts"

export const T3_VARIANTS = ["pi", "claude-bridge"] as const
export type T3Variant = typeof T3_VARIANTS[number]
export const isT3Variant = (value: string): value is T3Variant => (T3_VARIANTS as ReadonlyArray<string>).includes(value)

export const T3Code = Schema.Literals([
  "T3_ARGS_INVALID",
  "T3_FLAG_REFUSED",
  "T3_STARTUP_CONFLICT",
  "T3_ROLE_UNSUPPORTED",
  "T3_MAINTENANCE_REFUSED",
  "T3_AUTH_CHECK_UNSUPPORTED",
  "T3_PROFILE_UNKNOWN",
  "T3_PROFILE_NOT_CANONICAL",
  "T3_PROFILE_AGENT_DISABLED",
  "T3_REGISTRATION_INVALID",
  "T3_PI_UNQUALIFIED",
  "T3_LAUNCHER_UNQUALIFIED",
  "T3_PLATFORM_UNQUALIFIED",
  "T3_BRIDGE_UNQUALIFIED",
  "T3_HOST_UNAVAILABLE",
  "T3_PREPARE_BLOCKED",
  "T3_FACADE_COLLISION",
  "T3_FACADE_STALE",
  "T3_UNSAFE_PATH"
])
export type T3Code = typeof T3Code.Type
export class T3Error extends Schema.TaggedError<T3Error>()("T3Error", { code: T3Code, message: Schema.String }) {}
export const t3Error = (code: T3Code, message: string) => new T3Error({ code, message })

/** Optional model selection shared by every Pi role that may carry it. */
export interface ModelFlags {
  readonly model?: string
  readonly provider?: string
  readonly thinking?: string
}

export type T3Role =
  | { readonly role: "version" }
  | { readonly role: "auth-check"; readonly provider: string }
  | { readonly role: "inventory"; readonly trustFallback: boolean; readonly selection: ModelFlags }
  | { readonly role: "capability"; readonly selection: ModelFlags }
  | {
    readonly role: "real"
    readonly startup: { readonly kind: "fresh" } | { readonly kind: "session"; readonly file: string }
    readonly hook: string
    readonly selection: ModelFlags
    readonly tools?: string
  }
  | { readonly role: "fork"; readonly source: string; readonly selection: ModelFlags }

export interface T3Invocation {
  readonly profile: string
  readonly variant: T3Variant
  readonly role: T3Role
}

const VALUED = new Set(["--mode", "--session", "--fork", "--extension", "--model", "--provider", "--thinking", "--tools"])
const BARE = new Set(["--no-session", "--offline", "--no-extensions", "--no-tools", "--no-approve"])
/** Pi native maintenance and account subcommands: never run through a profile facade. */
const MAINTENANCE = new Set(["install", "remove", "uninstall", "update", "config", "auth", "mcp", "login", "logout", "list", "upgrade", "package", "packages"])

const PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const TOOLS = /^[A-Za-z][A-Za-z0-9_-]*(?:,[A-Za-z][A-Za-z0-9_-]*)*$/

const refuse = (code: T3Code, message: string) => Result.fail(t3Error(code, message))

const validValue = (flag: string, value: string): boolean => {
  switch (flag) {
    case "--mode": return value === "rpc"
    case "--session":
    case "--fork":
    case "--extension": return isSingleLineText(value) && isAbsoluteWithoutTraversal(value)
    case "--model": return isSingleLineText(value) && !value.startsWith("-") && !value.startsWith("@") && value.length <= 256
    case "--provider": return PROVIDER.test(value)
    case "--thinking": return (ThinkingLevels as ReadonlyArray<string>).includes(value)
    case "--tools": return TOOLS.test(value)
    default: return false
  }
}

/** Pure: classify the literal Pi argv T3 passes after hprof's `--`. */
export const parsePiRole = (argv: ReadonlyArray<string>): Result.Result<T3Role, T3Error> => {
  if (argv.some((arg) => typeof arg !== "string" || arg.includes("\0"))) return refuse("T3_ARGS_INVALID", "Pi arguments must be literal strings")
  if (argv.length === 1 && argv[0] === "--version") return Result.succeed({ role: "version" })
  const first = argv[0]
  if (first !== undefined && !first.startsWith("-")) {
    if (first === "auth" && argv.length === 6 && argv[1] === "check" && argv[2] === "--provider" && PROVIDER.test(argv[3]!) &&
      argv[4] === "--json" && argv[5] === "--no-refresh") {
      return Result.succeed({ role: "auth-check", provider: argv[3]! })
    }
    if (MAINTENANCE.has(first)) return refuse("T3_MAINTENANCE_REFUSED", "native Pi maintenance, account and configuration commands are not available through an hprof profile facade")
    return refuse("T3_ARGS_INVALID", "positional prompts are not accepted")
  }
  const seen = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--") return refuse("T3_ARGS_INVALID", "a second argument delimiter is not accepted")
    if (arg.startsWith("@")) return refuse("T3_ARGS_INVALID", "file arguments are not accepted")
    if (!arg.startsWith("-")) return refuse("T3_ARGS_INVALID", "positional prompts are not accepted")
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg
    if (arg.includes("=") || (!VALUED.has(arg) && !BARE.has(arg))) {
      return refuse("T3_FLAG_REFUSED", `unsupported Pi flag for the T3 adapter: ${/^--?[a-z][a-z0-9-]*$/.test(name) ? name : "(withheld)"}`)
    }
    if (seen.has(arg)) return refuse("T3_FLAG_REFUSED", `repeated Pi flag: ${arg}`)
    if (VALUED.has(arg)) {
      const value = argv[i + 1]
      if (value === undefined) return refuse("T3_ARGS_INVALID", `missing value for ${arg}`)
      if (!validValue(arg, value)) return refuse("T3_ARGS_INVALID", `invalid value for ${arg}`)
      seen.set(arg, value)
      i++
    } else seen.set(arg, true)
  }
  if (seen.get("--mode") !== "rpc") return refuse("T3_ROLE_UNSUPPORTED", "only T3's RPC roles and sole --version are supported")
  const startups = ["--no-session", "--session", "--fork"].filter((flag) => seen.has(flag))
  if (startups.length > 1) return refuse("T3_STARTUP_CONFLICT", `choose exactly one startup: ${startups.join(", ")}`)
  if (seen.has("--provider") && !seen.has("--model")) return refuse("T3_ARGS_INVALID", "--provider requires --model")

  const selection: ModelFlags = {
    ...(seen.has("--model") ? { model: seen.get("--model") as string } : {}),
    ...(seen.has("--provider") ? { provider: seen.get("--provider") as string } : {}),
    ...(seen.has("--thinking") ? { thinking: seen.get("--thinking") as string } : {})
  }
  const has = (...flags: ReadonlyArray<string>) => flags.every((flag) => seen.has(flag))
  /** Every present flag is one of the mode flag, the model flags or `allowed`. */
  const only = (...allowed: ReadonlyArray<string>) =>
    [...seen.keys()].every((flag) => flag === "--mode" || flag === "--model" || flag === "--provider" || flag === "--thinking" || allowed.includes(flag))

  if (seen.has("--no-session")) {
    if (has("--offline", "--no-extensions", "--no-tools") && only("--no-session", "--offline", "--no-extensions", "--no-tools")) {
      return Result.succeed({ role: "capability", selection })
    }
    if (has("--offline") && only("--no-session", "--offline", "--no-approve")) {
      return Result.succeed({ role: "inventory", trustFallback: seen.has("--no-approve"), selection })
    }
    return refuse("T3_ROLE_UNSUPPORTED", "unsupported no-session flag combination (inventory or extension-disabled capability only)")
  }
  if (seen.has("--fork")) {
    if (has("--offline", "--no-extensions", "--no-tools") && only("--fork", "--offline", "--no-extensions", "--no-tools")) {
      return Result.succeed({ role: "fork", source: seen.get("--fork") as string, selection })
    }
    return refuse("T3_ROLE_UNSUPPORTED", "a CLI fork must be offline with extensions and tools disabled")
  }
  if (!seen.has("--extension")) return refuse("T3_ROLE_UNSUPPORTED", "a real session requires the single trusted T3 --extension hook")
  if (!only("--session", "--extension", "--tools")) {
    return refuse("T3_ROLE_UNSUPPORTED", "real sessions do not accept offline, extension-disabling, tool-disabling or trust overrides")
  }
  return Result.succeed({
    role: "real",
    startup: seen.has("--session") ? { kind: "session", file: seen.get("--session") as string } : { kind: "fresh" },
    hook: seen.get("--extension") as string,
    selection,
    ...(seen.has("--tools") ? { tools: seen.get("--tools") as string } : {})
  })
}

/** Pure: `PROFILE VARIANT -- PI_ARGV...` (everything after the `t3-pi` subcommand, literal). */
export const parseT3Invocation = (tail: ReadonlyArray<string>): Result.Result<T3Invocation, T3Error> => {
  const [profile, variant, delimiter] = tail
  if (profile === undefined || variant === undefined || delimiter !== "--") {
    return refuse("T3_ARGS_INVALID", "usage: hprof t3-pi PROFILE VARIANT -- PI_ARGV...")
  }
  if (!isIdentifier(profile)) return refuse("T3_ARGS_INVALID", "PROFILE must be a canonical profile identifier")
  if (!isT3Variant(variant)) return refuse("T3_ARGS_INVALID", `VARIANT must be one of ${T3_VARIANTS.join(", ")}`)
  const role = parsePiRole(tail.slice(3))
  return Result.isFailure(role) ? Result.fail(role.failure) : Result.succeed({ profile, variant, role: role.success })
}
