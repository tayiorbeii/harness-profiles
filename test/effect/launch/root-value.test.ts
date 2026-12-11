// The composed root decision reaches the child environment: a string sets the root variable,
// `null` (Claude shared identity) guarantees it is absent even if the invoking env has it.
import * as path from "node:path"
import { describe, expect, test } from "bun:test"
import type { Plan } from "../../../src/domain/plan.ts"
import { planContribution } from "../../../src/launch/contributor.ts"
import { childEnvironment, type LaunchPlan } from "../../../src/launch/invocation.ts"

const basePlan = (agent: "claude" | "codex", rootValue: string | null | undefined) =>
  ({
    agent,
    executable: "/bin/native",
    prefixArgs: [],
    cwd: "/work",
    privateRoot: "/state/native",
    selected: [],
    environment: { inheritedNames: [], rootVariable: agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME" },
    launch: {
      executable: "/bin/native",
      args: ["--plugin-dir", { generated: "" }],
      env: {},
      envNames: [],
      ...(rootValue !== undefined ? { rootValue } : {})
    }
  }) as unknown as Plan & LaunchPlan

describe("composed root value", () => {
  test("Claude shared login retains the ordinary Keychain account selector without credential copying", () => {
    const plan = basePlan("claude", null)
    const env = childEnvironment(plan, { HOME: "/h", USER: "ordinary-account", CLAUDE_CONFIG_DIR: "/private", UNDECLARED_SECRET: "never-forward" }, planContribution(plan, "/gen"))
    expect(env.USER).toBe("ordinary-account")
    expect(env.HOME).toBe("/h")
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(env.UNDECLARED_SECRET).toBeUndefined()
  })

  test("null: the root variable is never set, even when the invoking environment has one", () => {
    const plan = basePlan("claude", null)
    const contribution = planContribution(plan, "/gen")
    expect(contribution.rootValue).toBeNull()
    expect(contribution.replaceBaseArgs?.args).toEqual(["--plugin-dir", path.normalize("/gen")])
    const env = childEnvironment(plan, { PATH: "/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "/somewhere" }, contribution)
    expect("CLAUDE_CONFIG_DIR" in env).toBe(false)
    expect(env.HOME).toBe("/h")
  })

  test("string: exactly that value; absent: the private root (v0.1 behaviour)", () => {
    const set = basePlan("claude", "/ordinary/claude")
    expect(childEnvironment(set, {}, planContribution(set, "/gen")).CLAUDE_CONFIG_DIR).toBe("/ordinary/claude")
    const codex = basePlan("codex", "/state/native")
    expect(childEnvironment(codex, {}, planContribution(codex, "/gen")).CODEX_HOME).toBe("/state/native")
    const legacy = basePlan("codex", undefined)
    expect(childEnvironment(legacy, {}, planContribution(legacy, "/gen")).CODEX_HOME).toBe("/state/native")
  })
})
