import { expect, test } from "bun:test"
import { Effect, Result } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { parse as parseYaml } from "yaml"
import { applyBindings, splitManifest, validateBindings } from "../../../src/domain/bindings.ts"
import { loadManifest, validateManifestData } from "../../../src/domain/manifest.ts"
import { planProfile } from "../../../src/domain/plan.ts"
import { checkForwarded } from "../../../src/launch/native-args/check.ts"
import { NativeVersion } from "../../../src/native/compose.ts"
import { failure, fixture, run } from "../domain/fixture.ts"

const MAIN = path.resolve(import.meta.dir, "../../../src/main.ts")

const codexFixture = () => {
  const f = fixture()
  f.data.version = 2
  f.data.native = { codex: { identity: "isolated" } }
  f.data.targets.codex = { executable: process.execPath, env: [] }
  f.data.hooks = {
    definitions: {
      active: { agent: "codex", event: "PreToolUse", command: process.execPath, args: ["", "a'b $HOME"], matcher: "Bash" },
      unused: { agent: "codex", event: "SessionStart", command: "/does/not/exist" }
    },
    base: ["active", "unused"]
  }
  f.data.profiles.dev.hooks = { add: ["active"], exclude: ["unused"] }
  f.save()
  return f
}

const plan = (file: string, version: string | null) => loadManifest(file).pipe(
  Effect.flatMap((manifest) => planProfile(manifest, "dev", "codex", "degraded")),
  Effect.provideService(NativeVersion, { read: () => Effect.succeed(version) })
)

test.skipIf(process.platform === "win32")("Codex plan renders only selected hooks and keeps preferences", async () => {
  const f = codexFixture()
  f.data.profiles.dev.settings = { codex: { model: "test-model" } }
  f.save()
  const withHooks = await run(plan(f.file, "0.179.0"))
  expect(withHooks.hooks?.selected.map((h) => h.id)).toEqual(["active"])
  if (!withHooks.launch || "refused" in withHooks.launch) throw new Error("expected a usable Codex plan")
  expect(withHooks.launch.args).toContain('model="test-model"')
  expect(withHooks.launch.args).toContain("features.hooks=true")
  const hook = withHooks.launch.args.find((arg) => typeof arg === "string" && arg.startsWith("hooks.PreToolUse="))
  expect(hook).toContain('matcher = "Bash"')
  expect(hook).toContain(JSON.stringify("'' 'a'\\''b $HOME'").slice(1, -1))
  expect(JSON.stringify(withHooks.launch.args)).not.toContain("/does/not/exist")
})

test.skipIf(process.platform === "win32")("unknown grants and ignored native matchers refuse", async () => {
  const f = codexFixture()
  f.data.hooks.definitions.active.event = "UserPromptSubmit"
  f.save()
  expect(await failure(plan(f.file, "0.179.0"))).toMatchObject({ code: "PLAN_HOOK_EVENT" })
  f.data.profiles.dev.hooks.exclude.push("missing")
  expect(validateManifestData(f.data)).toMatchObject({ _tag: "Failure", failure: { code: "MANIFEST_INVALID" } })
})

test.skipIf(process.platform === "win32")("every harness passes hooks on every version and flags only old or unreadable ones", async () => {
  const f = fixture()
  f.data.version = 2
  f.data.native = { codex: { identity: "isolated" }, claude: { identity: "isolated" }, pi: { identity: "isolated" } }
  f.write("hook.ts", "export default function () {}")
  const module = `${f.root}/hook.ts`
  const command = process.execPath
  f.data.targets = Object.fromEntries(["codex", "claude", "pi", "omp"].map((agent) => [agent, { executable: process.execPath, env: [] }]))
  f.data.hooks = {
    definitions: {
      codex: { agent: "codex", event: "PreToolUse", command },
      claude: { agent: "claude", event: "PreToolUse", command },
      pi: { agent: "pi", module },
      omp: { agent: "omp", module }
    },
    base: ["codex", "claude", "pi", "omp"]
  }
  f.save()
  const manifest = await run(loadManifest(f.file))
  for (const [agent, mode, tested] of [
    ["codex", "degraded", "0.171.0"], ["claude", "degraded", "2.1.333"], ["pi", "strict", "1.4.0"], ["omp", "degraded", "19.4.1"]
  ] as const) {
    for (const version of ["0.0.1", tested, "99.0.0", null]) {
      const p = await run(planProfile(manifest, "dev", agent, mode).pipe(
        Effect.provideService(NativeVersion, { read: () => Effect.succeed(version) })
      ))
      if (!p.launch || "refused" in p.launch) throw new Error(`expected a usable ${agent} plan on ${version}`)
      const delivered = agent === "claude" ? JSON.stringify(p.settings.hooks) : JSON.stringify(p.launch.args)
      expect(delivered, `${agent} ${version}`).toContain(agent === "pi" || agent === "omp" ? module : command)
      const flagged = version === null || version === "0.0.1"
      expect((p.launch.notices ?? []).some((line) => line.includes("passes the selected hooks anyway")), `${agent} ${version}`).toBe(flagged)
      expect(JSON.stringify(p).includes("may ignore them")).toBe(flagged)
    }
  }
})

test("a Codex launch with grants preserves its native review and selection", () => {
  for (const args of [
    ["--dangerously-bypass-hook-trust"],
    ["exec", "--ignore-user-config"],
    ["--disable=hooks"],
    ["exec", "-c", "hooks={}"],
    ["-cfeatures.hooks=false"]
  ]) {
    expect(checkForwarded("codex", args, true)).toMatchObject({ _tag: "Failure", failure: { code: "LAUNCH_FLAG_REFUSED" } })
    expect(checkForwarded("codex", args)._tag).toBe("Success")
  }
  expect(checkForwarded("codex", ["-c", "model=example", "exec", "test"], true)._tag).toBe("Success")
})

test.skipIf(process.platform === "win32")("Pi and OMP project selected modules through their native extension boundaries", async () => {
  const f = fixture()
  f.data.version = 2
  f.data.native = { pi: { identity: "isolated" } }
  f.data.targets.omp = { executable: "omp", env: [] }
  f.write("selected hook.ts", "export default function () {}")
  const module = `${f.root}/selected hook.ts`
  f.data.hooks = {
    definitions: {
      pi: { agent: "pi", module },
      omp: { agent: "omp", module },
      excluded: { agent: "omp", module: `${f.root}/absent.ts` }
    },
    base: ["pi", "omp", "excluded"]
  }
  f.data.profiles.dev.hooks = { add: [], exclude: ["excluded"] }
  f.save()
  const manifest = await run(loadManifest(f.file))
  for (const [agent, mode, flag, version] of [
    ["pi", "strict", "-e", "1.4.0"], ["omp", "degraded", "--hook", "19.4.1"]
  ] as const) {
    const p = await run(planProfile(manifest, "dev", agent, mode).pipe(
      Effect.provideService(NativeVersion, { read: () => Effect.succeed(version) })
    ))
    expect(p.hooks?.selected.map((h) => h.id)).toEqual([agent])
    if (!p.launch || "refused" in p.launch) throw new Error(`expected a usable ${agent} plan`)
    expect(p.launch.args[p.launch.args.indexOf(flag) + 1]).toBe(module)
  }
})

test.skipIf(process.platform === "win32")("Claude settings and Hermes read-only export contain only their selected command groups", async () => {
  const f = fixture()
  f.data.version = 2
  f.data.native = { claude: { identity: "isolated" } }
  f.data.targets.claude = { executable: "claude", env: [] }
  f.data.profiles.dev.settings = { claude: { model: "example" } }
  f.data.hooks = {
    definitions: {
      startup: { agent: "claude", event: "SessionStart", matcher: "startup", command: process.execPath, timeout: 5 },
      hermes: { agent: "hermes", event: "on_session_start", command: process.execPath },
      agy: { agent: "antigravity", event: "SessionStart", command: process.execPath }
    },
    base: ["startup", "hermes", "agy"]
  }
  f.save()
  const manifest = await run(loadManifest(f.file))
  const p = await run(planProfile(manifest, "dev", "claude", "degraded").pipe(
    Effect.provideService(NativeVersion, { read: () => Effect.succeed("2.1.353") })
  ))
  expect(p.hooks?.selected.map((h) => h.id)).toEqual(["startup"])
  expect(p.settings).toMatchObject({
    model: "example",
    hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", timeout: 5 }] }] }
  })
  expect(Object.keys(p.settings.hooks as object)).toEqual(["SessionStart"])
  expect(await failure(planProfile(manifest, "dev", "antigravity", "describe"))).toMatchObject({ code: "PLAN_HOOK_UNSUPPORTED" })
  const agentsDir = path.join(f.root, "agents")
  const exporter = path.resolve(import.meta.dir, "../../../scripts/agy-agents.ts")
  const rejected = Bun.spawnSync([process.execPath, exporter, "--profile", "dev", "--manifest", f.file, "--agents-dir", agentsDir], {
    cwd: f.root, env: { PATH: process.env.PATH!, HOME: f.root }, stdout: "pipe", stderr: "pipe"
  })
  expect(rejected.exitCode).toBe(1)
  expect(rejected.stderr.toString()).toContain("PLAN_HOOK_UNSUPPORTED")
  expect(fs.existsSync(agentsDir)).toBe(false)
  const target = path.join(f.root, "hermes")
  fs.mkdirSync(path.join(target, "skills"), { recursive: true })
  const config = "model: fixture\nhooks_auto_accept: false\n"
  const configFile = path.join(target, "config.yaml")
  fs.writeFileSync(configFile, config)
  const r = Bun.spawnSync([process.execPath, MAIN, "render", f.file, "dev", "hermes", "--target", target, "--json"], {
    cwd: f.root, env: { PATH: process.env.PATH!, HOME: f.root }, stdout: "pipe", stderr: "pipe"
  })
  expect(r.exitCode, r.stderr.toString()).toBe(0)
  const rendered = JSON.parse(r.stdout.toString())
  expect(rendered.hooks.selected.map((h: any) => h.id)).toEqual(["hermes"])
  expect(parseYaml(rendered.fragment.text)).toMatchObject({ hooks: { on_session_start: [{ command: expect.any(String) }] } })
  expect(rendered.fragment.text).not.toContain("hooks_auto_accept")
  expect(fs.readFileSync(configFile, "utf8")).toBe(config)
})

test("portable bindings carry hook executables and modules without replacing grant intent", () => {
  const f = codexFixture()
  f.data.hooks.base.push("pi")
  f.data.hooks.definitions.pi = { agent: "pi", module: `${f.root}/hook.js` }
  const { portable, bindings } = splitManifest(f.data, "fixture")
  const data = portable as typeof f.data
  expect(data.hooks.definitions).toMatchObject({ active: { command: null }, pi: { module: null } })
  expect(JSON.stringify(portable)).not.toContain(f.root)
  const loaded = validateBindings(bindings)
  if (Result.isFailure(loaded)) throw loaded.failure
  const applied = applyBindings(portable, loaded.success, "bindings:local#fixture")
  if (Result.isFailure(applied)) throw applied.failure
  expect(validateManifestData(applied.success.data)._tag).toBe("Success")
  expect(applied.success.origins["/hooks/definitions/pi/module"]).toBe("bindings:local#fixture")
  expect(applyBindings(portable, { ...loaded.success, hooks: { definitions: {} } }, "bindings:missing#fixture"))
    .toMatchObject({ _tag: "Failure", failure: { code: "BINDINGS_MISSING" } })
})
