// Forwarded native arguments at the launch seams: `hprof run` children and nativeInvocation
// (merge rules, conditional arguments, the launch report line).
import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import { defaultContribution, nativeInvocation } from "../../../src/launch/invocation.ts"
import { extensionNotice, unlistedNotice } from "../../../src/launch/lifetime.ts"
import { fixture } from "../domain/fixture.ts"
import { current } from "../views/helpers.ts"
import { native, runSync } from "./helpers.ts"

const OBSERVE = `console.log(JSON.stringify({args:process.argv.slice(2)}));`

const MUSTER = [
  "--session-id", "0193a1b2-c3d4", "--name", "worker-1", "--model", "anthropic/claude-opus-5-5:high",
  "--append-system-prompt", "You are worker 1.", "-ns", "--skill", "/skills/review", "--compact-at", "80000",
  "--approve", "--", "@/tmp/prompt.md"
]

describe("forwarded arguments at launch", () => {
  test("Muster's agent_launch argv reaches the native Pi child unchanged, after hprof's curated arguments", () => {
    const f = fixture(); native(f, OBSERVE)
    const r = runSync(["run", f.file, "dev", "pi", "strict", "--", ...MUSTER])
    expect(r.status).toBe(0)
    const args: Array<string> = JSON.parse(r.stdout).args
    expect(args.slice(-MUSTER.length)).toEqual(MUSTER)
    expect(args.indexOf("--no-approve")).toBeLessThan(args.indexOf("--approve"))
    // The launch report names the options that extended the profile, never their values.
    expect(r.stderr).toBe("hprof: profile extended at launch: --skill (adds a skill to the profile's selection for this run)\n")
  })

  test("a launch without merge options reports nothing", async () => {
    const p = await current(fixture())
    const inv = Result.getOrThrow(nativeInvocation(p, "/gen", ["--model", "m", "-p", "hi"], "linux"))
    expect(extensionNotice(inv)).toBeNull()
  })

  test("conditional arguments are dropped when the forwarded arguments use their option", async () => {
    const p = await current(fixture())
    const contribution = { ...defaultContribution, conditionalArgs: [{ omitWhen: "--no-mcp", args: ["-e", "/gen/mcp.ts"] }] }
    const kept = Result.getOrThrow(nativeInvocation(p, "/gen", ["-p", "hi"], "linux", contribution))
    expect(kept.args.join(" ")).toContain("-e /gen/mcp.ts -p hi")
    const dropped = Result.getOrThrow(nativeInvocation(p, "/gen", ["--no-mcp", "-p", "hi"], "linux", contribution))
    expect(dropped.args).not.toContain("/gen/mcp.ts")
    expect(dropped.args.slice(-3)).toEqual(["--no-mcp", "-p", "hi"])
    // `--no-mcp` after `--` is a message, not the option.
    expect(Result.getOrThrow(nativeInvocation(p, "/gen", ["--", "--no-mcp"], "linux", contribution)).args).toContain("/gen/mcp.ts")
  })

  test("Codex developer_instructions: hprof's references first, then the caller's text, in one override", async () => {
    const p = { ...(await current(fixture())), agent: "codex" as const }
    for (const form of [["-c", 'developer_instructions="Be terse."'], ["exec", "-c", "developer_instructions='Be terse.'"], ["--config=developer_instructions=Be terse."]]) {
      const inv = Result.getOrThrow(nativeInvocation(p, "/gen", form, "linux"))
      const overrides = inv.args.filter((a) => a.startsWith("developer_instructions="))
      expect(overrides).toHaveLength(1)
      const text: string = JSON.parse(overrides[0]!.slice("developer_instructions=".length))
      expect(text).toMatch(/^Operator-selected skill references .*\n\nBe terse\.$/s)
      expect(inv.args.filter((a) => a === "-c")).toHaveLength(1)
      expect(extensionNotice(inv)).toMatch(/^hprof: profile extended at launch: --config \(/)
    }
  })

  test("options the inventory doesn't list reach the child after hprof's arguments and are reported by name", async () => {
    const p = { ...(await current(fixture())), agent: "codex" as const }
    const inv = Result.getOrThrow(nativeInvocation(p, "/gen", ["--new-flag", "--new-opt=SECRET", "exec", "hi"], "linux"))
    expect(inv.args.slice(-4)).toEqual(["--new-flag", "--new-opt=SECRET", "exec", "hi"])
    const notice = unlistedNotice("codex", inv)
    expect(notice).toBe("hprof: not in hprof's codex option list, forwarded unchecked: --new-flag, --new-opt (run `bun run check:native-args` to classify them)")
    expect(unlistedNotice("codex", Result.getOrThrow(nativeInvocation(p, "/gen", ["exec", "hi"], "linux")))).toBeNull()
  })

  test("codex sandbox: the sandboxed command's own flags are not Codex options; options before it still are", async () => {
    const p = { ...(await current(fixture())), agent: "codex" as const }
    expect(Result.isSuccess(nativeInvocation(p, "/gen", ["sandbox", "--log-denials", "ls", "-la", "--profile", "x"], "linux"))).toBe(true)
    const refused = nativeInvocation(p, "/gen", ["sandbox", "-c", "mcp_servers.x.command=y", "ls"], "linux")
    expect(Result.isFailure(refused) && refused.failure.code).toBe("LAUNCH_FLAG_REFUSED")
  })

  test("Claude --append-system-prompt on a v1 plan is combined with hprof's reference text", async () => {
    const p = { ...(await current(fixture())), agent: "claude" as const }
    const inv = Result.getOrThrow(nativeInvocation(p, "/gen", ["--append-system-prompt", "Be terse.", "-p", "hi"], "linux"))
    const at = inv.args.indexOf("--append-system-prompt")
    expect(inv.args.filter((a) => a === "--append-system-prompt")).toHaveLength(1)
    expect(inv.args[at + 1]).toMatch(/^Operator-selected skill references .*\n\nBe terse\.$/s)
    expect(inv.args.slice(-2)).toEqual(["-p", "hi"])
  })
})
