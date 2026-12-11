// U1: v2 Pi plans describe what each route actually does (capability limitations and native
// controls), while v1 plans keep the v0.1 labels byte-for-byte (plan parity).
import { BunServices } from "@effect/platform-bun"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { loadManifest } from "../../../src/domain/manifest.ts"
import { capabilities, planProfile } from "../../../src/domain/plan.ts"
import { CODEX_PRIVATE_HOME_MCP, composeCodex, EdgeEnvironment, NativeVersion } from "../../../src/native/compose.ts"
import { fixture } from "../domain/fixture.ts"

const plan = (file: string, env: Record<string, string> = {}) =>
  Effect.runPromise(
    Effect.flatMap(loadManifest(file), (m) => planProfile(m, "dev", "pi", "strict")).pipe(
      Effect.provideService(EdgeEnvironment, env),
      Effect.provideService(NativeVersion, { read: () => Effect.succeed("1.4.0") }),
      Effect.provide(BunServices.layer)
    )
  )

const v2 = (native?: unknown) => {
  const f = fixture()
  const base = path.join(f.root, "base")
  fs.mkdirSync(base)
  fs.writeFileSync(path.join(base, "auth.json"), JSON.stringify({ fake: { type: "api_key", key: "FAKE" } }))
  f.data.version = 2
  f.data.native = { pi: { baseAgentDir: base, package: { root: path.join(f.root, "pkg"), node: "/usr/bin/node" }, ...(native as object ?? {}) } }
  f.save()
  return f
}

describe("v2 Pi plan labels", () => {
  test("v2 limitations no longer claim extensions/MCP are disabled; controls follow the route", async () => {
    const shared = await plan(v2().file)
    expect(shared.capability.selection).toBe("strict")
    expect(shared.capability.limitations.join(" ")).not.toMatch(/extensions, MCP, ambient context, prompts and themes disabled/)
    expect(shared.capability.limitations.join(" ")).toMatch(/selected MCP servers/)
    expect(shared.nativeControls).not.toContain("--no-mcp")
    expect(shared.nativeControls.join(" ")).toMatch(/generated SDK host/)
    expect(shared.nativeControls.join(" ")).toMatch(/noSkills/)

    const experimental = await plan(v2({ route: "base-agent-dir" }).file)
    expect(experimental.nativeControls).toContain("--session-dir <private root>/sessions")
    expect(experimental.nativeControls.join(" ")).toMatch(/PI_CODING_AGENT_DIR = base agent dir \(EXPERIMENTAL\)/)

    const isolated = await plan(v2({ identity: "isolated" }).file)
    expect(isolated.nativeControls.join(" ")).toMatch(/PI_CODING_AGENT_DIR = private root \(fresh identity\)/)
  })

  test("v1 plans keep the v0.1 Pi capability and controls", async () => {
    const f = fixture()
    const p = await plan(f.file)
    expect(p.capability).toEqual(capabilities.pi)
    expect(p.nativeControls).toEqual(["explicit --skill paths", "--no-skills", "--no-extensions", "--no-mcp", "--no-approve", "--no-context-files", "--no-prompt-templates", "--no-themes"])
  })
})

describe("Codex plan limitations", () => {
  test("U3: the trusted-project .codex MCP caveat is stated even with no MCP selected", async () => {
    const f = fixture()
    const home = path.join(f.root, "codex-home")
    fs.mkdirSync(home)
    fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-FAKE" }))
    const composition = await Effect.runPromise(
      composeCodex({ privateRoot: path.join(f.root, "state/native"), target: { executable: "/bin/codex", prefixArgs: [] }, skills: [], preferences: {}, mcp: [] }).pipe(
        Effect.provideService(EdgeEnvironment, { CODEX_HOME: home, HOME: f.root }),
        Effect.provideService(NativeVersion, { read: () => Effect.succeed("0.171.0") }),
        Effect.provide(BunServices.layer)
      )
    )
    expect(composition.limitations).toContain(CODEX_PRIVATE_HOME_MCP)
  })
})
