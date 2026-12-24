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
import { checkHookCommands, type SelectedNativeHook } from "../../../src/domain/hooks.ts"
import { agyHookFile, agyHookSpec, ownsAgyHookFile } from "../../../src/native/antigravity/hooks.ts"
import { claudeHookSettings } from "../../../src/native/claude/hooks.ts"
import { codexHookArgs } from "../../../src/native/codex/hooks.ts"
import { hermesHookFragment, hermesPlugins } from "../../../src/native/hermes/hooks.ts"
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

test.skipIf(process.platform === "win32")("launched harnesses receive hooks whatever version they report, with a flag for only old or unreadable ones", async () => {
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

test("modules can be any JavaScript or TypeScript file", () => {
  const f = codexFixture()
  for (const [ext, tag] of [["mjs", "Success"], ["cts", "Success"], ["ts", "Success"], ["py", "Failure"], ["json", "Failure"]] as const) {
    f.data.hooks.definitions.active = { agent: "pi", module: `/opt/hook.${ext}` }
    expect(validateManifestData(f.data)._tag).toBe(tag)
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
  f.data.targets.antigravity = { executable: "agy", env: [] }
  f.data.targets.hermes = { executable: "hermes", env: [] }
  f.save()
  const described = await run(loadManifest(f.file))
  for (const [agent, id] of [["antigravity", "agy"], ["hermes", "hermes"]] as const) {
    const plan = await run(planProfile(described, "dev", agent, "describe"))
    expect(plan.hooks?.selected.map((h) => h.id)).toEqual([id])
  }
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

const ok = <A, E>(result: Result.Result<A, E>): A => {
  if (Result.isFailure(result)) throw result.failure
  return result.success
}
const command = (agent: SelectedNativeHook["agent"], event: string, more: object = {}) =>
  ({ id: "h", agent, event, command: "/opt/my hook", ...more }) as SelectedNativeHook

test("each adapter renders native event names, regular expressions, long timeouts and handler fields", () => {
  const more = { matcher: "^mcp__.*(?<!x)$", timeout: 3600, options: { statusMessage: "Checking \u007f \"it\"", async: true } }
  const [, , , value] = ok(codexHookArgs([command("codex", "FutureEvent", more)], "linux"))
  const group = Bun.TOML.parse(value!) as any
  expect(group.hooks.FutureEvent).toEqual([{
    matcher: more.matcher, hooks: [{ type: "command", command: "'/opt/my hook'", timeout: 3600, ...more.options }]
  }])
  expect(ok(claudeHookSettings([command("claude", "FutureEvent", more)], "linux"))).toEqual({
    FutureEvent: [{ matcher: more.matcher, hooks: [{ type: "command", command: "'/opt/my hook'", timeout: 3600, ...more.options }] }]
  })
  expect(ok(hermesHookFragment([
    command("hermes", "pre_tool_call", { matcher: "(?i)read_.*", options: { fail_closed: true } }), command("hermes", "pre_tool_call", { matcher: "*" }),
    command("hermes", "future_event")
  ], "linux"))).toEqual({
    pre_tool_call: [{ command: "'/opt/my hook'", matcher: "(?i)read_.*", fail_closed: true }, { command: "'/opt/my hook'" }],
    future_event: [{ command: "'/opt/my hook'" }]
  })
  expect(ok(agyHookSpec([
    command("antigravity", "PreToolUse"), command("antigravity", "Stop", { timeout: 5 }), command("antigravity", "FutureEvent", { matcher: "a.*" })
  ], "linux"))).toEqual({
    PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "'/opt/my hook'" }] }],
    Stop: [{ type: "command", command: "'/opt/my hook'", timeout: 5 }],
    FutureEvent: [{ matcher: "a.*", hooks: [{ type: "command", command: "'/opt/my hook'" }] }]
  })
  for (const result of [
    codexHookArgs([command("codex", "Stop", { matcher: "a" })]), claudeHookSettings([command("claude", "Stop", { matcher: "a" })]),
    codexHookArgs([command("codex", "PreModelRequest", { matcher: "a" })]), claudeHookSettings([command("claude", "CwdChanged", { matcher: "a" })]),
    hermesHookFragment([command("hermes", "pre_llm_call", { matcher: "a" })]), agyHookSpec([command("antigravity", "Stop", { matcher: "a" })], "linux"),
    hermesHookFragment([command("hermes", "transform_tool_result", { matcher: "a" })]),
    hermesHookFragment([command("hermes", "transform_api_error_classification")]),
    hermesHookFragment([command("hermes", "on_tool_start", { options: { fail_closed: true } })]),
    hermesHookFragment([command("hermes", "pre_tool_call"), command("hermes", "pre_tool_call", { timeout: 20 })]),
    agyHookSpec([command("antigravity", "Stop", { options: { enabled: false } })], "linux"),
    claudeHookSettings([command("claude", "Stop", { options: { once: true } })])
  ]) expect(result._tag).toBe("Failure")
})

test("Hermes webhooks render under hooks.outbound and refuse what Hermes would drop", () => {
  const url = "https://ci.example.com/events"
  const hook = (event: string, handler: object, more: object = {}) =>
    ({ id: "ci", agent: "hermes", event, handler: { type: "http", url, ...handler }, ...more }) as SelectedNativeHook
  expect(ok(hermesHookFragment([
    hook("post_tool_call", { secret_env: "CI_SECRET", timeout: 60 }, { matcher: "terminal" }), hook("on_session_end", {}),
    command("hermes", "on_session_end")
  ], "linux"))).toEqual({
    outbound: [
      { name: "ci", url, secret_env: "CI_SECRET", timeout: 60, events: ["post_tool_call"], matcher: "terminal" },
      { name: "ci", url, events: ["on_session_end"] }
    ],
    on_session_end: [{ command: "'/opt/my hook'" }]
  })
  for (const hooks of [
    [hook("on_session_end", { type: "prompt" })], [hook("on_session_end", { url: "file:///tmp/x" })], [hook("on_session_end", { secret: "x" })],
    [hook("on_session_end", { secret_env: "not a name" })], [hook("on_session_end", { timeout: 61 })], [hook("on_session_end", { events: ["x"] })],
    [hook("on_session_end", {}, { matcher: "a" })],
    [hook("post_tool_call", {}, { matcher: "a" }), hook("post_tool_call", {}, { matcher: "b" })]
  ]) expect(hermesHookFragment(hooks)).toMatchObject({ _tag: "Failure", failure: { code: "RENDER_UNREPRESENTABLE" } })
})

test("handlers other than commands pass through, except ones Codex never runs", () => {
  const handler = { type: "mcp_tool", server: "docs", tool: "check", input: { "odd key": ["${tool_name}", 1, true], none: {} } }
  const hook = (agent: "codex" | "claude", fields: object) => ({ id: "h", agent, event: "PostToolUse", matcher: "Bash", handler: fields }) as SelectedNativeHook
  const [, , , value] = ok(codexHookArgs([hook("codex", handler)]))
  expect((Bun.TOML.parse(value!) as any).hooks.PostToolUse).toEqual([{ matcher: "Bash", hooks: [handler] }])
  const http = { type: "http", url: "http://localhost:1/x", headers: { Authorization: "Bearer $TOKEN" }, allowedEnvVars: ["TOKEN"] }
  expect(ok(claudeHookSettings([hook("claude", http)]))).toEqual({ PostToolUse: [{ matcher: "Bash", hooks: [http] }] })
  expect(codexHookArgs([hook("codex", { type: "prompt", prompt: "x" })])).toMatchObject({ failure: { code: "PLAN_HOOK_UNSUPPORTED" } })
  expect(codexHookArgs([hook("codex", { ...handler, input: { a: null } })])).toMatchObject({ failure: { code: "PLAN_HOOK_COMMAND" } })
})

test("manifests refuse overridden command fields and literal secrets in handlers", async () => {
  const f = codexFixture()
  const valid = () => validateManifestData(f.data)._tag
  const active = f.data.hooks.definitions.active
  active.options = { async: true }
  expect(valid()).toBe("Success")
  active.options = { command: "/other" }
  expect(valid()).toBe("Failure")
  delete active.options
  f.data.hooks.definitions.active = { agent: "claude", event: "PreToolUse", handler: { type: "command", command: "x" } }
  expect(valid()).toBe("Failure")
  f.data.hooks.definitions.active = { agent: "claude", event: "PreToolUse", handler: { type: "prompt", prompt: "Is this safe?" } }
  expect(valid()).toBe("Success")
  const check = (fields: object) => run(Effect.result(checkHookCommands([{ id: "h", agent: "claude", event: "Stop", handler: { type: "http", ...fields } }])))
  for (const fields of [
    { headers: { Authorization: "Bearer $TOKEN" } }, { headers: { "X-Team": "platform" } }, { prompt: "Check basic authentication and token handling" }
  ]) expect((await check(fields))._tag).toBe("Success")
  for (const fields of [
    { headers: { "X-Api-Key": "plain" } }, { headers: { Authorization: "Bearer abcdefgh12" } },
    { url: "https://user:pw@example.com/" }, { url: "https://example.com/?token=abc" }, { input: { list: ["sk-abcdefgh1234"] } }
  ]) {
    const result = await check(fields)
    expect(result).toMatchObject({ failure: { code: "PLAN_HOOK_COMMAND" } })
    expect(JSON.stringify(result)).not.toMatch(/plain|abcdefgh|pw@/)
  }
})

test("Windows starts Claude hooks directly and refuses words cmd.exe would rewrite", () => {
  const hook = (args: ReadonlyArray<string>) => ({ id: "h", agent: "codex", event: "Stop", command: "C:\\My Tools\\hook.exe", args }) as SelectedNativeHook
  expect(ok(claudeHookSettings([hook(["a b", "%X%", '"'])], "win32"))).toEqual({
    Stop: [{ hooks: [{ type: "command", command: "C:\\My Tools\\hook.exe", args: ["a b", "%X%", '"'] }] }]
  })
  const [, , , value] = ok(codexHookArgs([hook(["a & b", "dir\\", ""])], "win32"))
  expect((Bun.TOML.parse(value!) as any).hooks.Stop[0].hooks[0].command).toBe('"C:\\My Tools\\hook.exe" "a & b" "dir\\\\" ""')
  for (const word of ["%PATH%", "!PATH!", 'say "hi"', "x".repeat(9000)]) {
    expect(codexHookArgs([hook([word])], "win32")).toMatchObject({ failure: { code: "PLAN_HOOK_COMMAND" } })
  }
  expect(ok(agyHookSpec([command("antigravity", "Stop", { args: ["a & b"] })], "win32"))).toEqual({
    Stop: [{ type: "command", command: '"/opt/my hook" "a & b"' }]
  })
  expect(agyHookSpec([command("antigravity", "Stop", { args: ["%PATH%"] })], "win32")).toMatchObject({ failure: { code: "PLAN_HOOK_COMMAND" } })
})

test("an Antigravity hook file identifies its own unchanged content", () => {
  const text = agyHookFile("dev", ok(agyHookSpec([command("antigravity", "Stop")], "linux")))
  expect(ownsAgyHookFile("dev", text)).toBe(true)
  expect(ownsAgyHookFile("dev", agyHookFile("dev", {}))).toBe(true)
  for (const other of [text.replace("my hook", "other"), text.replace("hprof-dev", "mine"), `${text} `, "[]", "null", "not json", '{"mine":{}}\n']) {
    expect(ownsAgyHookFile("dev", other)).toBe(false)
  }
})

test("Claude handler types are refused on events that skip them", () => {
  const hook = (event: string, type: string) => ({ id: "h", agent: "claude", event, handler: { type } }) as SelectedNativeHook
  for (const [event, type] of [
    ["PermissionRequest", "agent"], ["SessionStart", "http"], ["SessionStart", "prompt"], ["Setup", "mcp_tool"], ["PreCompact", "agent"]
  ] as const) expect(claudeHookSettings([hook(event, type)])).toMatchObject({ failure: { code: "PLAN_HOOK_UNSUPPORTED" } })
  for (const [event, type] of [
    ["PermissionRequest", "prompt"], ["SessionStart", "mcp_tool"], ["Stop", "agent"], ["FutureEvent", "agent"]
  ] as const) expect(claudeHookSettings([hook(event, type)])._tag).toBe("Success")
})

test("literal secrets are refused in arguments and named fields", async () => {
  const outcome = async (hook: object) => (await run(Effect.result(checkHookCommands([{ id: "h", ...hook } as never]))))._tag
  const args = (...list: ReadonlyArray<string>) => outcome({ agent: "codex", event: "Stop", command: process.execPath, args: list })
  for (const list of [["--api-key", "value"], ["--api-key=value"], ["--auth-token", "value"], ["-H", "Authorization: Bearer abcdefgh"]]) expect(await args(...list)).toBe("Failure")
  for (const list of [["--token-file", "value"], ["--secret", "/run/secret"], ["--token", "--verbose"], ["--max-tokens", "5"], ["filter", "a b"]]) expect(await args(...list)).toBe("Success")
  const input = (fields: object) => outcome({ agent: "codex", event: "Stop", handler: { type: "mcp_tool", server: "s", tool: "t", input: fields } })
  expect(await input({ api_key: "value" })).toBe("Failure")
  expect(await input({ nested: { password: ["value"] } })).toBe("Failure")
  expect(await input({ api_key: "${tool_input.key}", secret_env: "NAME", text: "a token" })).toBe("Success")
  const headers = (fields: object) => outcome({ agent: "claude", event: "Stop", handler: { type: "http", url: "http://localhost/", headers: fields } })
  expect(await headers({ Cookie: "sid=value; preference=$PREFERENCE" })).toBe("Failure")
  expect(await headers({ Cookie: "sid=$SID; preference=${PREFERENCE}" })).toBe("Success")
})

test("a Hermes plugin grant enables the plugin by name", () => {
  const plugin = (handler: object, more: object = {}) =>
    ({ id: "p", agent: "hermes", event: "transform_api_error_classification", handler: { type: "plugin", name: "retry-rules", ...handler }, ...more }) as SelectedNativeHook
  expect(ok(hermesHookFragment([plugin({})]))).toBeUndefined()
  expect(hermesPlugins([plugin({}), plugin({}), command("hermes", "on_session_end")])).toEqual(["retry-rules"])
  for (const hook of [plugin({ name: "../x" }), plugin({ name: "" }), plugin({ allow: true }), plugin({}, { matcher: "a" })]) {
    expect(hermesHookFragment([hook])._tag).toBe("Failure")
  }
})
