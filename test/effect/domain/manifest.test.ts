// Manifest schema parity with v0.1 `validate`, value-safe errors, and plan
// output parity against the accepted JS implementation on the same fixtures.
import { describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { loadManifest, validateManifestData } from "../../../src/domain/manifest.ts"
import { planProfile } from "../../../src/domain/plan.ts"
import { digest } from "../../../src/domain/paths.ts"
import { failure, fixture, run } from "./fixture.ts"
import { v01 } from "../../fixtures/legacy/v01.ts"

// The bundled test-only reference is available even in an initial/shallow checkout.
const baseline = v01()
const oracle: any = await import(baseline.indexUrl)
const oldLoad = (file: string) => oracle.loadManifest(file)
const oldPlan = (...args: Array<unknown>) => oracle.plan(...args)
const oldValidate = (data: unknown) => oracle.validate(data)

const oldAccepts = (data: unknown) => {
  try { oldValidate(structuredClone(data)); return true } catch { return false }
}
const newAccepts = (data: unknown) => Result.isSuccess(validateManifestData(structuredClone(data)))

// Each mutation is applied to a fresh copy of the standard fixture manifest.
const mutations: Record<string, (d: any) => void> = {
  "unchanged": () => {},
  "null manifest": (d) => { for (const k of Object.keys(d)) delete d[k]; Object.setPrototypeOf(d, null) },
  "unknown top field": (d) => d.extra = 1,
  "version 2": (d) => d.version = 2,
  "version string": (d) => d.version = "1",
  "missing stateRoot": (d) => delete d.stateRoot,
  "relative stateRoot": (d) => d.stateRoot = "state",
  "traversal stateRoot": (d) => d.stateRoot = "/tmp/../etc",
  "backslash traversal": (d) => d.stateRoot = "/tmp/a\\..\\b",
  "dot segment ok": (d) => d.stateRoot = "/tmp/./state",
  "control char path": (d) => d.stateRoot = "/tmp/a\nb",
  "blank path": (d) => d.stateRoot = "   ",
  "sources array": (d) => d.sources = [],
  "sources null": (d) => d.sources = null,
  "bad source id": (d) => d.sources.Bad = d.sources.manual,
  "long source id": (d) => d.sources["a".repeat(65)] = d.sources.manual,
  "64-char id ok": (d) => d.sources["a".repeat(64)] = { ...d.sources.manual, root: "/elsewhere" },
  "source unknown field": (d) => d.sources.manual.extra = 1,
  "source bad origin": (d) => d.sources.manual.origin = "vendored",
  "source blank owner": (d) => d.sources.manual.owner = " ",
  "source missing owner": (d) => delete d.sources.manual.owner,
  "source relative draft": (d) => d.sources.manual.draftRoot = "drafts",
  "binding unknown source": (d) => d.bindings.alpha = { source: "nope", path: "alpha" },
  "binding prototype source": (d) => d.bindings.alpha = { source: "toString", path: "alpha" },
  "binding ok": (d) => d.bindings.alpha = { source: "authored", path: "alpha" },
  "binding nested ok": (d) => d.bindings.alpha = { source: "authored", path: "a/b" },
  "binding dot": (d) => d.bindings.alpha = { source: "authored", path: "./alpha" },
  "binding empty segment": (d) => d.bindings.alpha = { source: "authored", path: "a//b" },
  "binding absolute": (d) => d.bindings.alpha = { source: "authored", path: "/alpha" },
  "binding backslash": (d) => d.bindings.alpha = { source: "authored", path: "a\\b" },
  "binding extra": (d) => d.bindings.alpha = { source: "authored", path: "alpha", x: 1 },
  "binding bad id": (d) => d.bindings["A"] = { source: "authored", path: "alpha" },
  "base not array": (d) => d.base = "alpha",
  "base duplicate": (d) => d.base = ["alpha", "alpha"],
  "base non-string": (d) => d.base = [1],
  "profile bad id": (d) => d.profiles["dev_x"] = d.profiles.dev,
  "profile extra": (d) => d.profiles.dev.extra = true,
  "profile blank purpose": (d) => d.profiles.dev.purpose = "",
  "profile relative cwd": (d) => d.profiles.dev.cwd = "work",
  "profile missing add": (d) => delete d.profiles.dev.add,
  "profile exclude dup": (d) => d.profiles.dev.exclude = ["x", "x"],
  "settings empty ok": (d) => d.profiles.dev.settings = {},
  "settings other harness": (d) => d.profiles.dev.settings = { claude: {} },
  "settings array": (d) => d.profiles.dev.settings = [],
  "pi prefs ok": (d) => d.profiles.dev.settings = { pi: { defaultProvider: "anthropic", defaultModel: "m", defaultThinkingLevel: "max", quietStartup: "header" } },
  "pi quiet bool ok": (d) => d.profiles.dev.settings = { pi: { quietStartup: false } },
  "pi quiet string": (d) => d.profiles.dev.settings = { pi: { quietStartup: "yes" } },
  "pi thinking bad": (d) => d.profiles.dev.settings = { pi: { defaultThinkingLevel: "extreme" } },
  "pi unknown pref": (d) => d.profiles.dev.settings = { pi: { apiKey: "x" } },
  "pi blank model": (d) => d.profiles.dev.settings = { pi: { defaultModel: " " } },
  "pi null": (d) => d.profiles.dev.settings = { pi: null },
  "targets unknown agent": (d) => d.targets.cursor = { executable: "c", env: [] },
  "targets empty ok": (d) => d.targets = {},
  "target extra": (d) => d.targets.pi.extra = 1,
  "target missing env": (d) => delete d.targets.pi.env,
  "target env value": (d) => d.targets.pi.env = ["FOO=bar"],
  "target env lowercase": (d) => d.targets.pi.env = ["home"],
  "target env reserved": (d) => d.targets.pi.env = ["PI_CODING_AGENT_DIR"],
  "target env ok": (d) => d.targets.pi.env = ["ANTHROPIC_API_KEY", "_X1"],
  "target blank executable": (d) => d.targets.pi.executable = "",
  "prefix empty ok": (d) => d.targets.pi.prefixArgs = [],
  "prefix entrypoint ok": (d) => d.targets.pi.prefixArgs = ["/opt/pi/cli.mjs"],
  "prefix relative js": (d) => d.targets.pi.prefixArgs = ["cli.js"],
  "prefix two": (d) => d.targets.pi.prefixArgs = ["/a.js", "/b.js"],
  "prefix flag": (d) => d.targets.pi.prefixArgs = ["--skill"],
  "prefix nul": (d) => d.targets.pi.prefixArgs = ["/a\0.js"],
  "prefix not array": (d) => d.targets.pi.prefixArgs = "/a.js",
  "all six targets ok": (d) => { for (const a of ["claude", "codex", "antigravity", "hermes", "omp"]) d.targets[a] = { executable: a, env: [] } }
}

describe("manifest schema parity with v0.1 validate", () => {
  test("accepts and rejects exactly what the accepted validator does", () => {
    const f = fixture()
    const disagreements: Array<string> = []
    for (const [name, mutate] of Object.entries(mutations)) {
      const data = structuredClone(f.data); mutate(data)
      const input = name === "null manifest" ? null : data
      if (name === "binding prototype source") {
        // Deliberate fix: v0.1 accepted inherited Object.prototype names as sources.
        expect(newAccepts(input)).toBe(false)
        continue
      }
      if (name === "version 2") {
        // Deliberate contract change: manifest v2 (native-context fragments) is accepted;
        // v1-only content remains valid as v2.
        expect(oldAccepts(input)).toBe(false)
        expect(newAccepts(input)).toBe(true)
        continue
      }
      if (oldAccepts(input) !== newAccepts(input)) disagreements.push(`${name}: old=${oldAccepts(input)} new=${newAccepts(input)}`)
    }
    expect(disagreements).toEqual([])
  })

  test("failures carry stable codes and value-safe messages", async () => {
    const f = fixture(); const secret = "SECRET-DO-NOT-LOG"
    const cases: Array<(d: any) => void> = [
      (d) => d.targets.pi.env = [`TOKEN=${secret}`],
      (d) => d.targets.pi.executable = `${secret}\n`,
      (d) => d.targets.pi.prefixArgs = [`--api-key=${secret}`],
      (d) => d.profiles.dev.settings = { pi: { defaultModel: `${secret}\u0001` } },
      (d) => d.profiles.dev.settings = { pi: { defaultThinkingLevel: secret } },
      (d) => d.profiles.dev.settings = { pi: { [secret]: 1 } },
      (d) => d.bindings.alpha = { source: secret, path: "alpha" },
      (d) => d.sources[secret] = d.sources.manual,
      (d) => d.stateRoot = `relative/${secret}`,
      (d) => d.extra = secret
    ]
    for (const mutate of cases) {
      const data = structuredClone(f.data); mutate(data)
      fs.writeFileSync(f.file, JSON.stringify(data))
      const error: any = await failure(loadManifest(f.file))
      expect(error._tag).toBe("ManifestError")
      expect(error.code).toBe("MANIFEST_INVALID")
      expect(error.message).not.toContain(secret)
      expect(error.message).toMatch(/ \(at \$[^ ]*\)$/)
    }
    fs.writeFileSync(f.file, `{"secret":"${secret}" BAD}`)
    const malformed: any = await failure(loadManifest(f.file))
    expect([malformed.code, malformed.message]).toEqual(["MANIFEST_NOT_JSON", "manifest must be valid JSON (contents not logged)"])
    const missing: any = await failure(loadManifest(path.join(f.root, "absent.json")))
    expect(missing.code).toBe("MANIFEST_UNREADABLE")
    expect(missing.message).toContain("NotFound")
  })

  test("a UTF-8 BOM is preserved exactly as v0.1 reads it", async () => {
    const f = fixture()
    fs.writeFileSync(f.file, `\uFEFF${JSON.stringify(f.data)}`)
    expect(((await failure(loadManifest(f.file))) as any).code).toBe("MANIFEST_NOT_JSON")
    f.save()
    fs.writeFileSync(path.join(f.root, "authored/alpha/SKILL.md"), "\uFEFF---\nname: alpha\ndescription: BOM fixture\n---\n")
    const fresh = await run(Effect.flatMap(loadManifest(f.file), (m) => planProfile(m, "dev")))
    expect(fresh.selected[0]!.fingerprint).toBe(oldPlan(oldLoad(f.file), "dev").selected[0].fingerprint)
  })
})

describe("plan parity with v0.1 plan", () => {
  const variants: Record<string, (f: ReturnType<typeof fixture>) => [string, string]> = {
    "pi strict": () => ["pi", "strict"],
    "pi with env, prefix entrypoint and preferences": (f) => {
      f.data.targets.pi = { executable: "/usr/local/bin/node", prefixArgs: ["/opt/pi/cli.js"], env: ["HPROF_X"] }
      f.data.profiles.dev.settings = { pi: { defaultProvider: "p", defaultModel: "m", defaultThinkingLevel: "low", quietStartup: true } }
      return ["pi", "describe"]
    },
    "explicit binding": (f) => { f.data.bindings.gamma = { source: "managed", path: "gamma" }; return ["pi", "strict"] },
    "claude degraded": (f) => { f.data.targets.claude = { executable: "claude", env: [] }; return ["claude", "degraded"] },
    "codex describe": (f) => { f.data.targets.codex = { executable: "codex", env: [] }; return ["codex", "describe"] },
    "hermes describe": (f) => { f.data.targets.hermes = { executable: "hermes", env: [] }; return ["hermes", "describe"] }
  }
  for (const [name, setup] of Object.entries(variants)) {
    test(name, async () => {
      const f = fixture(); const [agent, mode] = setup(f); f.save()
      const old = oldPlan(oldLoad(f.file), "dev", agent, mode)
      const fresh = await run(Effect.flatMap(loadManifest(f.file), (m) => planProfile(m, "dev", agent as any, mode as any)))
      const { id, nativeContext, ...rest } = fresh
      expect(JSON.parse(JSON.stringify(rest))).toEqual(JSON.parse(JSON.stringify({ ...old, id: undefined })))
      // Same field order and values: the v0.1 id is the digest of the shared fields.
      expect(digest(rest)).toBe(old.id)
      expect(id).toBe(digest({ ...rest, nativeContext }))
      expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    })
  }
})
