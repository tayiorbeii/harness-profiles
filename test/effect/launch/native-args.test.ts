// Forwarded native arguments: one inventory-driven validator for every harness.
import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import type { AgentId } from "../../../src/domain/manifest.ts"
import { checkForwarded } from "../../../src/launch/native-args/check.ts"

const ok = (agent: AgentId, args: ReadonlyArray<string>) => {
  const r = checkForwarded(agent, args)
  if (Result.isFailure(r)) throw new Error(`${agent} ${JSON.stringify(args)}: ${r.failure.code} ${r.failure.message}`)
  return r.success
}
const code = (agent: AgentId, args: ReadonlyArray<string>) => {
  const r = checkForwarded(agent, args)
  return Result.isFailure(r) ? r.failure.code : "ok"
}

describe("Pi forwarded arguments", () => {
  test("Muster's agent_launch argv passes; extension flags are deferred to Pi", () => {
    const muster = [
      "--session-id", "0193a1b2-c3d4", "--name", "worker-1", "--model", "anthropic/claude-opus-5-5:high",
      "--append-system-prompt", "You are worker 1.", "-ns", "--skill", "/skills/review", "--compact-at", "80000",
      "--approve", "-e", "/ext/muster/index.ts", "--", "@/tmp/prompt.md"
    ]
    const r = ok("pi", muster)
    expect(r.deferred).toEqual(["--compact-at"])
    expect(r.merges.map((m) => m.option)).toEqual(["--skill", "--extension"])
  })

  test("every built-in pass option is accepted", () => {
    for (const args of [
      ["--provider", "openai", "--model", "gpt"], ["--system-prompt", "x"], ["--mode", "json"], ["-p", "hello"], ["-c"], ["-r"],
      ["--session", "0193a1b2"], ["--fork", "/other/session.jsonl"], ["--no-session"], ["-n", "x"], ["--models", "a,b"], ["-nt"], ["-nbt"],
      ["-t", "read"], ["-xt", "bash"], ["--thinking", "high"], ["-ne"], ["-np"], ["--use-theme", "dark"], ["--no-themes"], ["-nc"],
      ["--export", "s.jsonl", "out.html"], ["--list-models"], ["--list-models", "sonnet"], ["--verbose"], ["--tui-mode", "regular"],
      ["-a"], ["-na"], ["--offline"], ["-h"], ["-v"], ["@prompt.md", "hello"], ["-p", "--", "- a dash-led prompt"]
    ]) expect(ok("pi", args).merges).toEqual([])
  })

  test("merge options are reported as launch-time extensions", () => {
    expect(ok("pi", ["--skill", "/s", "--prompt-template", "/p", "--theme", "/t", "-e", "builtin:codemode", "--no-mcp"]).merges.map((m) => [m.option, m.rule ?? null]))
      .toEqual([["--skill", null], ["--prompt-template", null], ["--theme", null], ["--extension", null], ["--no-mcp", "pi-no-mcp"]])
  })

  test("refusals say why and what to do instead", () => {
    for (const args of [
      ["--api-key", "sk-x"], ["--session-dir", "/elsewhere"], ["--session", "/home/u/.pi/agent/sessions/x.jsonl"],
      ["-e", "npm:pi-thing"], ["-e", "git:github.com/x/y"], ["-e", "https://x/y.ts"], ["-e", "builtin:mcp"],
      ["--name", "x", "--api-key=sk-x"]
    ]) expect(code("pi", args)).toBe("LAUNCH_FLAG_REFUSED")
    const r = checkForwarded("pi", ["--api-key", "sk-secret"])
    expect(Result.isFailure(r) && r.failure.message).toContain("env var")
    expect(Result.isFailure(r) && r.failure.message).not.toContain("sk-secret")
  })

  test("subcommands are refused only as the first argument, as Pi dispatches them", () => {
    for (const sub of ["install", "remove", "uninstall", "update", "list", "config", "auth", "mcp"]) expect(code("pi", [sub])).toBe("LAUNCH_SUBCOMMAND_REFUSED")
    expect(code("pi", ["-p", "list"])).toBe("ok")
    expect(code("pi", ["--", "auth"])).toBe("ok")
  })

  test("syntax the Pi parser rejects or that could smuggle a refused flag", () => {
    expect(code("pi", ["--model=gpt"])).toBe("LAUNCH_ARGS_INVALID")
    expect(code("pi", ["--name", "--api-key"])).toBe("LAUNCH_ARGS_INVALID")
    expect(code("pi", ["--model"])).toBe("LAUNCH_ARGS_INVALID")
    // Unknown shorts go to Pi (no bundles in Pi, so one can't hide a known option).
    expect(ok("pi", ["-x", "-pc"]).deferred).toEqual(["-x", "-pc"])
    expect(code("pi", ["bad\0arg"])).toBe("LAUNCH_ARGS_INVALID")
    // Extension flags: Pi's own rule takes the next token unless it starts with - or @.
    expect(ok("pi", ["--plan", "--switchboard", "@f.md"]).deferred).toEqual(["--plan", "--switchboard"])
    expect(ok("pi", ["--compact-at=80000"]).deferred).toEqual(["--compact-at"])
  })
})
