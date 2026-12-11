// T3 adapter argv contract (acceptance A01-A05): the dedicated role parser for
// `hprof t3-pi PROFILE VARIANT -- PI_ARGV...`. Fixture vectors are the exact
// argv the pinned shipped T3 Pi driver (t3code 886f8e20, provider-pi
// mcpInjection.ts buildPiRpcLaunch, status.ts, adapter.ts fork, textGeneration.ts)
// produces for an instance with empty launchArgs.
import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import { validateForwarded } from "../../src/launch/invocation.ts"
import { parsePiRole, parseT3Invocation, type T3Role } from "../../src/integrations/t3/roles.ts"

const role = (argv: ReadonlyArray<string>): T3Role => {
  const parsed = parsePiRole(argv)
  if (Result.isFailure(parsed)) throw new Error(`${parsed.failure.code}: ${parsed.failure.message}`)
  return parsed.success
}
const code = (argv: ReadonlyArray<string>): string => {
  const parsed = parsePiRole(argv)
  return Result.isFailure(parsed) ? parsed.failure.code : `accepted:${parsed.success.role}`
}

const HOOK = "/Users/someone/Library/Caches/t3/pi/t3-mcp-extension.ts"
const SESSION = "/Users/someone/.local/state/hprof/integrations/t3/profiles/dev/pi/sessions/s.jsonl"
const PINNED = {
  version: ["--version"],
  authCheck: ["auth", "check", "--provider", "anthropic", "--json", "--no-refresh"],
  inventory: ["--mode", "rpc", "--no-session", "--offline"],
  inventoryTrustFallback: ["--mode", "rpc", "--no-session", "--no-approve", "--offline"],
  capability: ["--mode", "rpc", "--no-session", "--offline", "--no-extensions", "--no-tools"],
  realFresh: ["--mode", "rpc", "--extension", HOOK],
  realResume: ["--mode", "rpc", "--session", SESSION, "--extension", HOOK],
  fork: ["--mode", "rpc", "--offline", "--no-extensions", "--no-tools", "--fork", SESSION]
} as const

describe("A01 version-only", () => {
  test("sole --version is the version role; nothing else is", () => {
    expect(role(PINNED.version)).toEqual({ role: "version" })
    expect(code(["-v"])).toBe("T3_FLAG_REFUSED")
    expect(code(["--version", "--offline"])).toBe("T3_FLAG_REFUSED")
    expect(code(["--mode", "rpc", "--version"])).toBe("T3_FLAG_REFUSED")
  })
})

describe("A02 pinned T3 argv fixtures", () => {
  test("every pinned invocation maps to exactly its role", () => {
    expect(role(PINNED.inventory)).toEqual({ role: "inventory", trustFallback: false, selection: {} })
    expect(role(PINNED.inventoryTrustFallback)).toEqual({ role: "inventory", trustFallback: true, selection: {} })
    expect(role(PINNED.capability)).toEqual({ role: "capability", selection: {} })
    expect(role(PINNED.realFresh)).toEqual({ role: "real", startup: { kind: "fresh" }, hook: HOOK, selection: {} })
    expect(role(PINNED.realResume)).toEqual({ role: "real", startup: { kind: "session", file: SESSION }, hook: HOOK, selection: {} })
    expect(role(PINNED.fork)).toEqual({ role: "fork", source: SESSION, selection: {} })
    expect(role(PINNED.authCheck)).toEqual({ role: "auth-check", provider: "anthropic" })
  })

  test("bounded model/provider/thinking flags per role; tool selection only for real sessions", () => {
    const model = ["--model", "claude-opus-5-5", "--provider", "claude-bridge", "--thinking", "high"]
    const selection = { model: "claude-opus-5-5", provider: "claude-bridge", thinking: "high" }
    expect(role([...PINNED.inventory, ...model])).toMatchObject({ role: "inventory", selection })
    expect(role([...PINNED.capability, ...model])).toMatchObject({ role: "capability", selection })
    expect(role([...PINNED.fork, ...model])).toMatchObject({ role: "fork", selection })
    expect(role([...PINNED.realResume, ...model, "--tools", "read,bash"])).toMatchObject({ role: "real", selection, tools: "read,bash" })
    expect(role(["--mode", "rpc", "--model", "openai/gpt-x:latest", "--extension", HOOK])).toMatchObject({ selection: { model: "openai/gpt-x:latest" } })
    expect(code([...PINNED.capability, "--tools", "read"])).toBe("T3_ROLE_UNSUPPORTED")
    expect(code([...PINNED.inventory, "--tools", "read"])).toBe("T3_ROLE_UNSUPPORTED")
    expect(code([...PINNED.inventory, "--provider", "anthropic"])).toBe("T3_ARGS_INVALID")
    expect(code([...PINNED.inventory, "--thinking", "extreme"])).toBe("T3_ARGS_INVALID")
    expect(code([...PINNED.inventory, "--model", "-x"])).toBe("T3_ARGS_INVALID")
  })

  test("the hprof envelope: PROFILE VARIANT -- PI_ARGV", () => {
    const ok = parseT3Invocation(["ui-expert", "claude-bridge", "--", ...PINNED.inventory])
    expect(Result.isSuccess(ok) && ok.success).toMatchObject({ profile: "ui-expert", variant: "claude-bridge", role: { role: "inventory" } })
    for (const tail of [
      ["ui-expert", "pi", ...PINNED.inventory], // missing delimiter
      ["ui-expert", "--", ...PINNED.inventory],
      ["ui-expert", "codex", "--", "--version"],
      ["UI Expert", "pi", "--", "--version"],
      ["ui--expert", "pi", "--", "--version"],
      []
    ]) {
      const parsed = parseT3Invocation(tail)
      expect(Result.isFailure(parsed) && parsed.failure.code).toBe("T3_ARGS_INVALID")
    }
  })
})

describe("A03 literal argv", () => {
  test("spaces, quotes, Unicode and shell metacharacters survive as one literal value", () => {
    const weird = "/tmp/a b/\"q'/ünï—cødé/$(touch x);|&`id`*?[x]~{a,b}/s.jsonl"
    expect(role(["--mode", "rpc", "--session", weird, "--extension", HOOK])).toMatchObject({ startup: { kind: "session", file: weird } })
    expect(role([...PINNED.fork.slice(0, -1), weird])).toMatchObject({ role: "fork", source: weird })
    expect(role([...PINNED.inventory, "--model", "mödel with spaces 'and' \"quotes\" $HOME"])).toMatchObject({ selection: { model: "mödel with spaces 'and' \"quotes\" $HOME" } })
    // Control characters/NUL and relative or traversing paths are not literal file arguments.
    expect(code(["--mode", "rpc", "--session", "/tmp/a\nb", "--extension", HOOK])).toBe("T3_ARGS_INVALID")
    expect(code(["--mode", "rpc", "--session", "/tmp/a\0b", "--extension", HOOK])).toBe("T3_ARGS_INVALID")
    expect(code(["--mode", "rpc", "--session", "rel/s.jsonl", "--extension", HOOK])).toBe("T3_ARGS_INVALID")
    expect(code(["--mode", "rpc", "--session", "/tmp/../etc/s.jsonl", "--extension", HOOK])).toBe("T3_ARGS_INVALID")
  })
})

describe("A04 conflicting, unknown and unsafe roles/resources are refused", () => {
  test.each([
    ["unknown flag", [...PINNED.inventory, "--verbose"], "T3_FLAG_REFUSED"],
    ["equals form", ["--mode=rpc", "--no-session", "--offline"], "T3_FLAG_REFUSED"],
    ["extra resource: skill", [...PINNED.realFresh, "--skill", "/x"], "T3_FLAG_REFUSED"],
    ["extra resource: second extension", [...PINNED.realFresh, "-e", "/x.ts"], "T3_FLAG_REFUSED"],
    ["session directory", [...PINNED.realFresh, "--session-dir", "/x"], "T3_FLAG_REFUSED"],
    ["api key", [...PINNED.inventory, "--api-key", "k"], "T3_FLAG_REFUSED"],
    ["system prompt", [...PINNED.realFresh, "--system-prompt", "x"], "T3_FLAG_REFUSED"],
    ["repeated flag", [...PINNED.realFresh, "--extension", HOOK], "T3_FLAG_REFUSED"],
    ["missing value", ["--mode", "rpc", "--extension"], "T3_ARGS_INVALID"],
    ["positional prompt", [...PINNED.realFresh, "hello"], "T3_ARGS_INVALID"],
    ["@file", [...PINNED.realFresh, "@prompt.md"], "T3_ARGS_INVALID"],
    ["delimiter bypass", [...PINNED.realFresh, "--", "--no-extensions"], "T3_ARGS_INVALID"],
    ["non-rpc mode", ["--mode", "json", "--no-session", "--offline"], "T3_ARGS_INVALID"],
    ["no mode", ["--no-session", "--offline"], "T3_ROLE_UNSUPPORTED"],
    ["no-session + session", ["--mode", "rpc", "--no-session", "--session", SESSION, "--offline"], "T3_STARTUP_CONFLICT"],
    ["session + fork", ["--mode", "rpc", "--session", SESSION, "--fork", SESSION, "--offline", "--no-extensions", "--no-tools"], "T3_STARTUP_CONFLICT"],
    ["real without hook", ["--mode", "rpc", "--session", SESSION], "T3_ROLE_UNSUPPORTED"],
    ["real with extensions disabled", [...PINNED.realFresh, "--no-extensions"], "T3_ROLE_UNSUPPORTED"],
    ["real with trust override", [...PINNED.realFresh, "--no-approve"], "T3_ROLE_UNSUPPORTED"],
    ["real offline", [...PINNED.realFresh, "--offline"], "T3_ROLE_UNSUPPORTED"],
    ["capability with trust fallback", [...PINNED.capability, "--no-approve"], "T3_ROLE_UNSUPPORTED"],
    ["inventory with hook", [...PINNED.inventory, "--extension", HOOK], "T3_ROLE_UNSUPPORTED"],
    ["inventory online", ["--mode", "rpc", "--no-session"], "T3_ROLE_UNSUPPORTED"],
    ["fork with tools", ["--mode", "rpc", "--offline", "--no-extensions", "--fork", SESSION], "T3_ROLE_UNSUPPORTED"],
    ["fork with hook", [...PINNED.fork, "--extension", HOOK], "T3_ROLE_UNSUPPORTED"]
  ] as const)("%s", (_name, argv, expected) => {
    expect(code(argv)).toBe(expected)
  })

  test("refusals name flags, never the supplied values", () => {
    const parsed = parsePiRole([...PINNED.inventory, "--model", "secret-canary-\u0001"])
    expect(Result.isFailure(parsed) && parsed.failure.message).not.toContain("secret-canary")
    const unknown = parsePiRole([...PINNED.inventory, "--canary-token=abc"])
    expect(Result.isFailure(unknown) && unknown.failure.message).not.toContain("abc")
  })

  test("ordinary launches follow the Pi argument inventory, not the T3 role parser", () => {
    // The adapter's pinned role argv does not widen or narrow ordinary forwarding (native-args/pi.ts).
    for (const flag of ["--api-key", "--session-dir"]) {
      const result = validateForwarded("pi", [flag, "x"])
      expect(Result.isFailure(result) && result.failure.code).toBe("LAUNCH_FLAG_REFUSED")
    }
    for (const argv of [["--fork", "x"], ["--extension", "/x"], ["--no-tools"], ["--no-extensions"], ["--no-approve"]]) {
      expect(Result.isSuccess(validateForwarded("pi", argv))).toBe(true)
    }
    expect(Result.isSuccess(validateForwarded("pi", ["--mode", "rpc", "--no-session", "--offline", "--version"]))).toBe(true)
  })
})

describe("A05 native maintenance and auth check", () => {
  test.each(["install", "update", "remove", "uninstall", "config", "login", "logout", "mcp", "list"])("%s is refused", (sub) => {
    expect(code([sub, "x"])).toBe("T3_MAINTENANCE_REFUSED")
  })
  test("only the exact pinned auth-check form is recognised; other auth commands are maintenance", () => {
    expect(code(PINNED.authCheck)).toBe("accepted:auth-check")
    expect(code(["auth", "check", "--provider", "anthropic", "--json"])).toBe("T3_MAINTENANCE_REFUSED")
    expect(code(["auth", "check", "--provider", "anthropic", "--json", "--no-refresh", "--verbose"])).toBe("T3_MAINTENANCE_REFUSED")
    expect(code(["auth", "login"])).toBe("T3_MAINTENANCE_REFUSED")
  })
})
