import { expect, test } from "bun:test"
import { Effect } from "effect"
import { loadManifest, validateManifestData } from "../../../src/domain/manifest.ts"
import { planProfile } from "../../../src/domain/plan.ts"
import { checkForwarded } from "../../../src/launch/native-args/check.ts"
import { NativeVersion } from "../../../src/native/compose.ts"
import { failure, fixture, run } from "../domain/fixture.ts"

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

const plan = (file: string, version: string) => loadManifest(file).pipe(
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

test.skipIf(process.platform === "win32")("unknown grants, unqualified versions and ignored native matchers refuse", async () => {
  const f = codexFixture()
  expect(await failure(plan(f.file, "0.9.0"))).toMatchObject({ code: "PLAN_HOOK_VERSION" })
  f.data.hooks.definitions.active.event = "UserPromptSubmit"
  f.save()
  expect(await failure(plan(f.file, "0.179.0"))).toMatchObject({ code: "PLAN_HOOK_EVENT" })
  f.data.profiles.dev.hooks.exclude.push("missing")
  expect(validateManifestData(f.data)).toMatchObject({ _tag: "Failure", failure: { code: "MANIFEST_INVALID" } })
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
