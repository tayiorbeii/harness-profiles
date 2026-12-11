// Claude Bridge context identity and changed-context refusal (D07 inputs; synthetic function checks,
// not acceptance A29 on the host path, which waits for ownership/session wiring). Selected skills
// come from the ordinary resolver over a disposable fixture: no real profiles, config or transcripts.
import { BunServices } from "@effect/platform-bun"
import { describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { loadManifest } from "../../src/domain/manifest.ts"
import { resolveProfile } from "../../src/domain/skills.ts"
import { SUPPORTED_BRIDGE, type BridgeModuleIdentity } from "../../src/integrations/t3/bridge.ts"
import { type BridgeContextInput, bridgeContextStamp, checkBridgeContext } from "../../src/integrations/t3/bridge-context.ts"
import { fixture, type Fixture } from "./domain/fixture.ts"

const MODULE: BridgeModuleIdentity = { packageName: SUPPORTED_BRIDGE.packageName, version: SUPPORTED_BRIDGE.version, bindingVersion: SUPPORTED_BRIDGE.bindingVersion }
const OPERATIONS = ["resume", "fork", "reload"] as const

const resolved = (f: Fixture, profile = "dev") =>
  Effect.runPromise(Effect.flatMap(loadManifest(f.file), (manifest) => resolveProfile(manifest, profile)).pipe(Effect.provide(BunServices.layer)))

const contextOf = async (f: Fixture, overrides: Partial<BridgeContextInput> = {}): Promise<BridgeContextInput> => {
  const resolution = await resolved(f)
  return { profile: resolution.profile, variant: "claude-bridge", skills: resolution.selected, module: MODULE, policy: "hprof-t3-v1", ...overrides }
}

const refusal = (stored: unknown, current: ReturnType<typeof bridgeContextStamp>, operation: typeof OPERATIONS[number]) => {
  const result = checkBridgeContext(stored, current, operation)
  if (Result.isSuccess(result)) throw new Error("expected a refusal")
  return result.failure
}

describe("deterministic nonsecret context identity", () => {
  test("same resolved context gives the same stamp; skill order alone does not change it", async () => {
    const f = fixture()
    const input = await contextOf(f)
    expect(input.skills.map((s) => s.id)).toEqual(["alpha", "gamma"])
    const stamp = bridgeContextStamp(input)
    expect(bridgeContextStamp(await contextOf(f))).toEqual(stamp)
    expect(bridgeContextStamp({ ...input, skills: [...input.skills].reverse() })).toEqual(stamp)
    expect(stamp.identity).toMatch(/^[0-9a-f]{64}$/)
  })

  test("the stamp holds no paths, config, token or environment values", async () => {
    const f = fixture()
    process.env.HPROF_BRIDGE_CONTEXT_CANARY = "bridge-context-canary-value"
    try {
      const text = JSON.stringify(bridgeContextStamp(await contextOf(f)))
      expect(text).not.toContain(f.root)
      expect(text).not.toContain("bridge-context-canary-value")
      expect(text).not.toContain("SKILL.md")
      expect(Object.keys(JSON.parse(text)).sort()).toEqual(["components", "identity", "kind", "profile", "variant", "version"])
    } finally {
      delete process.env.HPROF_BRIDGE_CONTEXT_CANARY
    }
  })

  test("a SKILL.md byte change changes identity; an mtime-only touch does not", async () => {
    const f = fixture()
    const before = bridgeContextStamp(await contextOf(f))
    const file = path.join(f.root, "authored/alpha/SKILL.md")
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(file, later, later)
    expect(bridgeContextStamp(await contextOf(f))).toEqual(before)
    fs.appendFileSync(file, "One more line.\n")
    const after = bridgeContextStamp(await contextOf(f))
    expect(after.identity).not.toBe(before.identity)
    expect(after.components.skills).not.toBe(before.components.skills)
    expect(after.components.module).toBe(before.components.module)
  })
})

describe("resume/fork/reload refusal before transcript activation", () => {
  test("same context is valid for every operation and nothing is rebuilt", async () => {
    const f = fixture()
    const stamp = bridgeContextStamp(await contextOf(f))
    const stored = JSON.parse(JSON.stringify(stamp))
    for (const operation of OPERATIONS) expect(Result.isSuccess(checkBridgeContext(stored, bridgeContextStamp(await contextOf(f)), operation))).toBe(true)
  })

  test("each changed component refuses with a new-session instruction naming that component", async () => {
    const f = fixture()
    const base = await contextOf(f)
    const stored = bridgeContextStamp(base)
    const cases: ReadonlyArray<readonly [string, BridgeContextInput, string]> = [
      ["profile id", { ...base, profile: "other" }, "profile"],
      ["variant", { ...base, variant: "pi" }, "profile"],
      ["skill added", { ...base, skills: [...base.skills, { id: "beta", name: "beta", fingerprint: "f".repeat(64) }] }, "skills"],
      ["skill removed", { ...base, skills: base.skills.slice(1) }, "skills"],
      ["skill content", { ...base, skills: base.skills.map((s, i) => (i === 0 ? { ...s, fingerprint: "0".repeat(64) } : s)) }, "skills"],
      ["skill native name", { ...base, skills: base.skills.map((s, i) => (i === 0 ? { ...s, name: "alpha-renamed" } : s)) }, "skills"],
      ["module version", { ...base, module: { ...MODULE, version: "0.9.4-hprof-t3.2" as any } }, "module"],
      ["binding version", { ...base, module: { ...MODULE, bindingVersion: 2 as any } }, "module"],
      ["policy", { ...base, policy: "hprof-t3-v2" as any }, "policy"]
    ]
    for (const [label, changed, component] of cases) {
      const current = bridgeContextStamp(changed)
      expect(current.identity, label).not.toBe(stored.identity)
      for (const operation of OPERATIONS) {
        const refused = refusal(stored, current, operation)
        expect(refused.code, label).toBe("T3_BRIDGE_CONTEXT_CHANGED")
        expect(refused.changed, label).toEqual([component as any])
        expect(refused.operation).toBe(operation)
        expect(refused.message).toContain(`start a new ${current.profile}/${current.variant} session`)
        expect(refused.message).toContain(operation)
      }
    }
  })

  test("a membership change through the real resolver refuses resume", async () => {
    const f = fixture()
    const stored = bridgeContextStamp(await contextOf(f))
    f.data.profiles.dev.exclude = []
    f.save()
    const refused = refusal(stored, bridgeContextStamp(await contextOf(f)), "resume")
    expect(refused.changed).toEqual(["skills"])
  })

  test("absent, foreign and tampered stamps are refused as absent or unowned", async () => {
    const f = fixture()
    const current = bridgeContextStamp(await contextOf(f))
    for (const operation of OPERATIONS) {
      expect(refusal(undefined, current, operation).code).toBe("T3_BRIDGE_CONTEXT_ABSENT")
      expect(refusal(null, current, operation).code).toBe("T3_BRIDGE_CONTEXT_ABSENT")
      for (const foreign of [{}, "stamp", { ...current, kind: "other" }, { ...current, version: 2 }, { ...current, components: { ...current.components, skills: "x" } }]) {
        expect(refusal(foreign, current, operation).code).toBe("T3_BRIDGE_CONTEXT_UNOWNED")
      }
      // Identity not derived from its own components: not a stamp this integration wrote.
      expect(refusal({ ...current, identity: "a".repeat(64) }, current, operation).code).toBe("T3_BRIDGE_CONTEXT_UNOWNED")
      expect(refusal({ ...current, components: { ...current.components, policy: "b".repeat(64) } }, current, operation).code).toBe("T3_BRIDGE_CONTEXT_UNOWNED")
    }
  })
})
