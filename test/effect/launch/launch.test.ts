// Port of test/launch.test.js plus Effect lifetime cases, at the public seams:
// `bun src/main.ts run ...` children and the launch module's Effects.
import { describe, expect, test } from "bun:test"
import { Effect, Exit, Fiber, Layer } from "effect"
import { BunServices } from "@effect/platform-bun"
import * as fs from "node:fs"
import * as path from "node:path"
import { childEnvironment, defaultContribution, type LaunchContribution, type LaunchPlan, withheldEnvironmentNames } from "../../../src/launch/invocation.ts"
import { FORWARDED_SIGNALS, launchProfile } from "../../../src/launch/lifetime.ts"
import { fixture } from "../domain/fixture.ts"
import { crash, current, layer, realFs, replan } from "../views/helpers.ts"
import { native, runSync, start } from "./helpers.ts"

const OBSERVE = `console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),root:process.env.PI_CODING_AGENT_DIR,keys:Object.keys(process.env)}));`

const paneEnvironment = {
  TMUX_PANE: "fixture-pane-tmux",
  HERDR_ENV: "fixture-managed",
  HERDR_PANE_ID: "fixture-pane-herdr",
  HERDR_TAB_ID: "fixture-tab",
  HERDR_WORKSPACE_ID: "fixture-workspace",
  HC_TERMINAL_ID: "fixture-terminal"
}
const endpoints = { HC_TERMINAL_SOCKET: "fixture-core-endpoint", MOSHI_SOCKET_PATH: "fixture-moshi-endpoint" }
const controls = { HC_SCOPE: "fixture-scope", TMUX: "fixture-tmux-endpoint" }
const unrelated = {
  OPENAI_API_KEY: "fixture-provider",
  HTTPS_PROXY: "fixture-proxy",
  DISPLAY: "fixture-desktop",
  SSH_AUTH_SOCK: "fixture-signing",
  MOSHI_CLIENT: "fixture-plugin",
  HERDR_PANE_ID_EXTRA: "fixture-similar-prefix"
}
const ambient = { ...paneEnvironment, ...endpoints, ...controls, ...unrelated }
const endpointNames = Object.keys(endpoints)
const missingOptIn = "XDG_RUNTIME_DIR"

const observedNames = { ...ambient, [missingOptIn]: "fixture-missing", PI_CONFIG_FILES: "fixture-unexpected-config" }
const observeEnvironment = `Object.entries(${JSON.stringify(observedNames)}).map(([name, value]) => {
  const actual = process.env[name]; return { present: actual !== undefined, matches: actual === value };
})`
const expectedObservation = (delivered: Readonly<Record<string, string>>, qualifying = false) =>
  Object.keys(observedNames).map((name) => {
    const matches = Object.hasOwn(delivered, name)
    return { present: matches || (qualifying && name === "PI_CONFIG_FILES"), matches }
  })

const withheldLines = (stderr: string) => stderr.split(/\r?\n/).filter((line) => line.includes("LAUNCH_ENV_WITHHELD"))
const withheldLine = (agent: string, names: string) =>
  `hprof: note[LAUNCH_ENV_WITHHELD]: withheld ${names}. To pass needed names, list them in targets.${agent}.env.`
const expectNoAmbientValues = (output: string) => {
  for (const value of Object.values(ambient)) expect(output).not.toContain(value)
}
const fixtureCli = (f: ReturnType<typeof fixture>) => {
  const env = { HOME: f.root, USERPROFILE: f.root, TMPDIR: f.root, TMP: f.root, TEMP: f.root, PATH: f.root, HPROF_CONFIG: path.join(f.root, "registered.json") }
  return (args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
    runSync(args, { cwd: f.data.profiles.dev.cwd, env: { ...env, ...extra } })
}

describe("child environment policies", () => {
  const platform = {
    PATH: "upper-path", Path: "title-path", HOME: "home", USER: "user", USERPROFILE: "profile-home",
    SystemRoot: "title-system", SYSTEMROOT: "upper-system", ComSpec: "title-shell", COMSPEC: "upper-shell",
    PATHEXT: "extensions", TEMP: "temp", TMP: "tmp", TMPDIR: "tmpdir", TERM: "term", COLORTERM: "color-term",
    LANG: "language", LC_ALL: "locale", NO_COLOR: ""
  }
  const plan: LaunchPlan = {
    agent: "pi", executable: "pi", prefixArgs: [], cwd: "work", privateRoot: "private-root", selected: [],
    environment: { rootVariable: "PI_CODING_AGENT_DIR", inheritedNames: [] }
  }
  const fixed = { PI_CODING_AGENT_DIR: "private-root", PI_OFFLINE: "1", PI_TELEMETRY: "0" }

  test("T3 file-only and real-session shapes retain the base selector", () => {
    const source = { ...platform, ...paneEnvironment, ...unrelated, FIXTURE_CONTRIBUTION: "contribution" }
    expect(childEnvironment(plan, source)).toEqual({ ...platform, ...fixed })
    const session = { ...plan, environment: { ...plan.environment, inheritedNames: ["HC_TERMINAL_ID"] } }
    const contribution = { ...defaultContribution, envNames: ["FIXTURE_CONTRIBUTION"] }
    expect(childEnvironment(session, source, contribution)).toEqual({
      ...platform, HC_TERMINAL_ID: "fixture-terminal", FIXTURE_CONTRIBUTION: "contribution", ...fixed
    })
  })

  test("ordinary lookup preserves empty values, honors literals and reports only missing watched keys", () => {
    const source = { ...ambient, HERDR_ENV: "", HC_SESSION: "", hc_session: "different-case", herdr_pane_id: "different-case" }
    const declared = { ...plan, environment: { ...plan.environment, inheritedNames: ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_TERMINAL_SOCKET", missingOptIn] } }
    const contribution = {
      ...defaultContribution,
      envNames: ["HC_TERMINAL_SOCKET"],
      env: { TMUX_PANE: "literal-pane", MOSHI_SOCKET_PATH: "", PI_CODING_AGENT_DIR: "ignored", PI_OFFLINE: "0", PI_TELEMETRY: "1" }
    }
    const selected = childEnvironment(declared, source, contribution, "ordinary")
    expect(selected).toEqual({
      ...paneEnvironment, HERDR_ENV: "", TMUX_PANE: "literal-pane", HC_TERMINAL_SOCKET: "fixture-core-endpoint", MOSHI_SOCKET_PATH: "", ...fixed
    })
    expect(withheldEnvironmentNames(source, selected)).toEqual(["HC_SCOPE", "HC_SESSION", "TMUX"])
    expect(childEnvironment(plan, { herdr_pane_id: "different-case" }, defaultContribution, "ordinary")).toEqual(fixed)
    expect(withheldEnvironmentNames({ hc_session: "different-case" }, selected)).toEqual([])
  })
})

describe("ordinary launch environment", () => {
  test("spawned launches follow the platform's environment key casing", () => {
    const f = fixture()
    native(f, `console.log(JSON.stringify({
      upperPane: process.env.HERDR_PANE_ID === "fixture-lower-pane",
      lowerPane: process.env.herdr_pane_id === "fixture-lower-pane",
      upperPanePresent: Object.hasOwn(process.env, "HERDR_PANE_ID") || process.env.HERDR_PANE_ID !== undefined,
      lowerPanePresent: Object.hasOwn(process.env, "herdr_pane_id") || process.env.herdr_pane_id !== undefined,
      upperSession: Object.hasOwn(process.env, "HC_SESSION") || process.env.HC_SESSION !== undefined,
      lowerSession: Object.hasOwn(process.env, "hc_session") || process.env.hc_session !== undefined
    }));`)
    const run = fixtureCli(f)(["run", f.file, "dev", "pi", "strict", "--"], {
      herdr_pane_id: "fixture-lower-pane", hc_session: "fixture-lower-session"
    })
    const windows = process.platform === "win32"
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({
      upperPane: windows, lowerPane: windows, upperPanePresent: windows, lowerPanePresent: windows,
      upperSession: false, lowerSession: false
    })
    expect(withheldLines(run.stderr)).toEqual(windows ? [withheldLine("pi", "HC_SESSION")] : [])
    expect(run.stderr).not.toContain("fixture-lower-session")
  })

  test("registered OMP names and aliases share pane context and endpoint grants with qualification and hooks", () => {
    const f = fixture()
    const receipt = path.join(f.root, "qualification.json")
    const hook = path.join(f.root, "hook.mjs")
    f.write("hook.mjs", `console.log(JSON.stringify(${observeEnvironment}));`)
    f.data.version = 2
    f.data.base = ["alpha"]
    f.data.profiles.dev.add = []
    f.data.profiles.dev.aliases = ["fixture-alias"]
    native(f, `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      import { spawnSync } from "node:child_process";
      import path from "node:path";
      const args = process.argv.slice(2);
      if (args[0] === "--version") {
        console.log("19.6.1");
      } else if (args[0] === "skill" && args[1] === "list" && args.at(-1) === "--json") {
        const config = process.env.PI_CONFIG_FILES;
        const overlay = Boolean(config && path.basename(config) === "overlay.yml" &&
          path.basename(path.dirname(config)).startsWith("hprof-omp-qualify-") &&
          readFileSync(config, "utf8").includes('includeSkills:\\n    - "alpha"'));
        writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ env: ${observeEnvironment}, overlay }));
        console.log(JSON.stringify({ skills: [{ name: "alpha", baseDir: ${JSON.stringify(path.join(f.root, "authored", "alpha"))} }] }));
      } else {
        const flag = args.indexOf("--config");
        const config = args[flag + 1];
        const generated = flag >= 0 && path.basename(config) === "hprof-omp.yml" && existsSync(config) ? readFileSync(config, "utf8") : "";
        const overlay = generated.includes("customDirectories:") && !generated.includes("includeSkills:");
        const hook = spawnSync(process.execPath, [${JSON.stringify(hook)}], { encoding: "utf8" });
        if (hook.status !== 0) process.exit(51);
        console.log(JSON.stringify({ env: JSON.parse(hook.stdout), overlay }));
      }
    `, "omp")
    const cli = fixtureCli(f)
    const registration = cli(["register", f.file, "--json"])
    expect(registration.status, registration.stderr).toBe(0)
    const apply = cli(["register", f.file, "--apply", "--expect", JSON.parse(registration.stdout).previewId])
    expect(apply.status, apply.stderr).toBe(0)

    const check = (name: string, source: Readonly<Record<string, string>>, delivered: Readonly<Record<string, string>>, notices: string[]) => {
      fs.rmSync(receipt, { force: true })
      const run = cli([name, "omp"], source)
      expect(run.status, run.stderr).toBe(0)
      expect(JSON.parse(fs.readFileSync(receipt, "utf8"))).toEqual({ env: expectedObservation(delivered, true), overlay: true })
      expect(JSON.parse(run.stdout)).toEqual({ env: expectedObservation(delivered), overlay: true })
      expect(run.stderr).toContain("CURATION_LIMITED")
      expect(withheldLines(run.stderr)).toEqual(notices)
      expectNoAmbientValues(run.stdout + run.stderr)
      for (const name of Object.keys(unrelated)) expect(run.stdout + run.stderr).not.toContain(name)
    }
    check("dev", ambient, paneEnvironment, [withheldLine("omp", "HC_SCOPE, HC_TERMINAL_SOCKET, MOSHI_SOCKET_PATH, TMUX")])
    f.data.targets.omp.env = [...endpointNames, missingOptIn]; f.save()
    const granted = { ...paneEnvironment, ...endpoints }
    check("fixture-alias", ambient, granted, [withheldLine("omp", "HC_SCOPE, TMUX")])
    check("fixture-alias", granted, granted, [])

    for (const format of [[], ["--json"]]) {
      const args = ["plan", f.file, "dev", "omp", "degraded", ...format]
      const quiet = cli(args)
      const active = cli(args, ambient)
      expect(quiet.status, quiet.stderr).toBe(0)
      expect(active).toEqual(quiet)
      const id = format.length === 0 ? /^plan id ([a-f0-9]{64})$/m.exec(active.stdout)?.[1] : JSON.parse(active.stdout).id
      expect(id).toMatch(/^[a-f0-9]{64}$/)
      expectNoAmbientValues(active.stdout + active.stderr)
      expect(withheldLines(active.stderr)).toEqual([])
      for (const name of [...Object.keys(paneEnvironment), ...Object.keys(controls), ...Object.keys(unrelated)]) {
        // A watched key like TMUX can occur as a substring elsewhere in a plan.
        expect(active.stdout + active.stderr).not.toMatch(new RegExp(`\\b${name}\\b`))
      }
    }
  })

  test("explicit v1 Pi run carries pane context and retains fixed controls", () => {
    const f = fixture()
    native(f, `console.log(JSON.stringify({ env: ${observeEnvironment}, root: process.env.PI_CODING_AGENT_DIR, offline: process.env.PI_OFFLINE, telemetry: process.env.PI_TELEMETRY }));`)
    f.data.targets.pi.env = [missingOptIn]; f.save()
    const cli = fixtureCli(f)
    const plan = cli(["plan", f.file, "dev", "pi", "strict", "--json"])
    expect(plan.status, plan.stderr).toBe(0)
    const run = cli(["run", f.file, "dev", "pi", "strict", "--"], {
      ...paneEnvironment, ...unrelated, HC_TERMINAL_SOCKET: endpoints.HC_TERMINAL_SOCKET, PI_OFFLINE: "0", PI_TELEMETRY: "1"
    })
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({
      env: expectedObservation(paneEnvironment), root: JSON.parse(plan.stdout).privateRoot, offline: "1", telemetry: "0"
    })
    expect(run.stderr.trim()).toBe(withheldLine("pi", "HC_TERMINAL_SOCKET"))
    expectNoAmbientValues(run.stdout + run.stderr)
  })
})

describe("run", () => {
  test("forwards literal argv, cwd, env names, root, stdio and exit status without shell", async () => {
    const f = fixture(); native(f, `${OBSERVE}console.error('native-diagnostic');process.exitCode=17;`)
    const r = runSync(["run", f.file, "dev", "pi", "strict", "--", "--print", '$(touch never); & "quoted"', "--", "after"])
    expect(r.status).toBe(17)
    const observed = JSON.parse(r.stdout)
    expect(observed.args).toContain("--no-skills"); expect(observed.args).toContain("--no-approve")
    expect(observed.args.slice(-4)).toEqual(["--print", '$(touch never); & "quoted"', "--", "after"])
    expect(observed.cwd).toBe(fs.realpathSync(f.data.profiles.dev.cwd))
    const p = await current(f)
    expect(observed.root).toBe(p.privateRoot)
    expect(observed.keys).not.toContain("PI_SESSION_FILE")
    expect(r.stderr).toBe("native-diagnostic\n") // hprof itself adds nothing
    const env = childEnvironment(p, { PATH: "bin", OPENAI_API_KEY: "SECRET", HOME: "home" })
    expect(env.OPENAI_API_KEY).toBeUndefined(); expect(env.HOME).toBe("home")
    const contributed = childEnvironment(p, { EXTRA: "x", PATH: "bin" }, { ...defaultContribution, envNames: ["EXTRA"], env: { LITERAL: "1", PI_CODING_AGENT_DIR: "/elsewhere" } })
    expect(contributed).toMatchObject({ EXTRA: "x", LITERAL: "1", PI_CODING_AGENT_DIR: p.privateRoot, PI_OFFLINE: "1" })
  })

  test("native arguments are exactly those after the first --", () => {
    const f = fixture(); native(f, OBSERVE)
    for (const args of [["run", f.file, "dev", "pi", "strict", "extra", "--", "--print"], ["run", f.file, "dev", "pi", "strict"], ["run", f.file, "dev", "pi", "strict", "extra"]]) {
      const r = runSync(args)
      expect(r.status).toBe(2); expect(r.stdout).toBe("")
      expect(r.stderr).toBe("hprof: error[USAGE]: run requires <manifest> <profile> <agent> <strict|degraded> -- [native argv...]\n")
    }
    // A native flag without the separator is rejected by the parser itself (usage, before any I/O).
    const flag = runSync(["run", f.file, "dev", "pi", "strict", "--print"])
    expect(flag.status).toBe(2); expect(flag.stderr).toMatch(/\nhprof: error\[USAGE\]: unrecognized flag: --print\n$/)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    const r = runSync(["run", f.file, "dev", "pi", "strict", "--", "--help", "--version"])
    expect(JSON.parse(r.stdout).args.slice(-2)).toEqual(["--help", "--version"])
  }, 20_000)

  test("conflicting native flags and subcommands fail before apply; env values never appear in plan", () => {
    const f = fixture(); native(f, "process.exit(0)")
    for (const args of [["--session-dir", "bad"], ["--api-key", "bad"], ["-e", "npm:bad"], ["--extension=x"], ["--session", "/bad/s.jsonl"], ["auth", "bad"], ["list"]]) {
      const r = runSync(["run", f.file, "dev", "pi", "strict", "--", ...args])
      expect(r.status).toBe(1); expect(r.stderr).toMatch(/^hprof: error\[LAUNCH_(FLAG_REFUSED|SUBCOMMAND_REFUSED|ARGS_INVALID)\]/)
      expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    }
    f.data.targets.pi.env = ["HPROF_TEST_SECRET"]; f.save()
    const plan = runSync(["plan", f.file, "dev", "--json"], { env: { HPROF_TEST_SECRET: "DO-NOT-RECORD" } })
    expect(plan.status, plan.stderr).toBe(0)
    expect(plan.stdout).not.toContain("DO-NOT-RECORD")
  }, 30_000)

  test("credential flag values and malformed manifest contents are not echoed in errors", () => {
    const f = fixture(); native(f, "process.exit(0)")
    const r = runSync(["run", f.file, "dev", "pi", "strict", "--", "--api-key=SECRET-DO-NOT-LOG"])
    expect(r.status).toBe(1); expect(r.stderr).not.toContain("SECRET-DO-NOT-LOG")
    fs.writeFileSync(f.file, '{"secret":"SECRET-DO-NOT-LOG" BAD}')
    for (const args of [["validate", f.file], ["run", f.file, "dev", "pi", "strict", "--"]]) expect(runSync(args).stderr).not.toContain("SECRET-DO-NOT-LOG")
  })

  test("sessions of one profile run concurrently; the view is protected while any runs; other profiles are independent", async () => {
    const f = fixture(); native(f, `console.log('READY');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`)
    f.data.profiles.other = { ...f.data.profiles.dev }; f.save()
    const root = path.join((await current(f)).privateRoot, "..")
    const run = (profile: string) => ["run", f.file, profile, "pi", "strict", "--"]
    // Two sessions of the SAME profile started together (they race for the apply gate), plus another profile.
    const a = start(run("dev")); const a2 = start(run("dev")); const b = start(run("other"))
    await Promise.all([a.waitFor("READY"), a2.waitFor("READY"), b.waitFor("READY")])
    expect(fs.readdirSync(path.join(root, "leases"))).toHaveLength(2)
    expect(fs.existsSync(path.join(root, ".lock"))).toBe(false) // the gate is not held for a session's lifetime
    for (const args of [["apply", f.file, "dev"], ["remove", f.file, "dev"]]) {
      const refused = runSync(args)
      expect(refused.status).toBe(1); expect(refused.stderr).toMatch(/^hprof: error\[VIEW_IN_USE\]: view in use by a running session/)
    }
    f.data.profiles.dev.add = []; f.save() // a changed profile still launches beside the running sessions
    const changed = start(run("dev")); await changed.waitFor("READY")
    expect(fs.readdirSync(path.join(root, "leases"))).toHaveLength(3)
    a.child.stdin.end(); a2.child.stdin.end(); b.child.stdin.end(); changed.child.stdin.end()
    for (const session of [a, a2, b, changed]) expect((await session.finished()).status).toBe(0)
    expect(fs.readdirSync(path.join(root, "leases"))).toEqual([]); expect(fs.existsSync(path.join(root, ".lock"))).toBe(false)
    expect(runSync(["apply", f.file, "dev"]).status).toBe(0) // once the sessions have exited the view can change again
  }, 30_000)

  test("a launch repairs what a killed hprof left: a dead owner's lock and an interrupted step", async () => {
    const f = fixture(); native(f, "process.exit(0)")
    expect(runSync(["run", f.file, "dev", "pi", "strict", "--"]).status).toBe(0)
    f.data.profiles.dev.add = []; f.save()
    expect(crash("apply", f.file, "rename", "receipt.json.next", 75)).toBe(75) // leaves .lock (dead pid) + journal
    const root = path.join((await current(f)).privateRoot, "..")
    for (const leftover of [".lock", "journal.json"]) expect(fs.existsSync(path.join(root, leftover))).toBe(true)
    const r = runSync(["run", f.file, "dev", "pi", "strict", "--"])
    expect(r).toMatchObject({ status: 0, stderr: "" })
    for (const leftover of [".lock", "journal.json", "receipt.json.next"]) expect(fs.existsSync(path.join(root, leftover))).toBe(false)
    expect(fs.readdirSync(path.join(root, "leases"))).toEqual([])
  }, 30_000)

  test.skipIf(process.platform === "win32")("unhandled native termination remains a termination signal at the wrapper", () => {
    const f = fixture(); native(f, "process.kill(process.pid,'SIGTERM');")
    const result = runSync(["run", f.file, "dev", "pi", "strict", "--"])
    expect(result.signal).toBe("SIGTERM"); expect(result.status).toBeNull()
  })

  test.skipIf(process.platform === "win32")("real child stdin/stdout and wrapper signal propagation (exactly once per signal)", async () => {
    const f = fixture()
    native(f, `let n=0;process.on('SIGINT',()=>{n++;setTimeout(()=>{console.error('SIGINT x'+n);process.exit(30+n)},300)});process.on('SIGTERM',()=>{console.error('FORWARDED');process.exit(29)});console.log('READY');process.stdin.on('data',d=>process.stdout.write('echo:'+d));`)
    const echo = start(["run", f.file, "dev", "pi", "strict", "--"])
    await echo.waitFor("READY"); echo.child.stdin.write("hello\n"); await echo.waitFor("echo:hello")
    echo.child.kill("SIGTERM")
    const term = await echo.finished()
    expect(term.status).toBe(29); expect(term.stderr).toBe("FORWARDED\n")
    const int = start(["run", f.file, "dev", "pi", "strict", "--"])
    await int.waitFor("READY"); int.child.kill("SIGINT")
    const interrupted = await int.finished()
    expect(interrupted.stderr).toBe("SIGINT x1\n"); expect(interrupted.status).toBe(31)
  })
})

describe("launch lifetime (Effect seam)", () => {
  const services = Layer.merge(BunServices.layer, layer())

  test("refused readiness performs no mutation", async () => {
    const f = fixture(); native(f, "process.exit(0)"); const p = await current(f)
    const contribution: LaunchContribution = { ...defaultContribution, readiness: { ok: false, code: "PI_CONTEXT_MISSING", message: "base Pi auth.json not found; choose an explicit base" } }
    const exit = await Effect.runPromiseExit(launchProfile(p, replan(f), [], contribution).pipe(Effect.provide(services)))
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("PI_CONTEXT_MISSING")
    const invalid = await Effect.runPromiseExit(launchProfile(p, replan(f), [], { ...contribution, readiness: { ok: false, code: "lower case" } }).pipe(Effect.provide(services)))
    expect(JSON.stringify(invalid)).toContain("LAUNCH_NOT_READY")
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("contributions replace the base route, add args/env and generated files", async () => {
    const f = fixture(); const out = path.join(f.root, "observed.json")
    const host = native(f, "(await import('node:fs')).writeFileSync(process.env.OBSERVED,JSON.stringify({args:process.argv.slice(2),literal:process.env.LITERAL}))")
    const p = await current(f)
    const generation = path.join(p.viewRoot, p.id)
    const contribution: LaunchContribution = {
      env: { OBSERVED: out, LITERAL: "yes" },
      envNames: [],
      args: ["-e", path.join(generation, "hprof-mcp.mjs")],
      replaceBaseArgs: { executable: process.execPath, prefixArgs: [host], args: ["--host-config", path.join(generation, "host.json")] },
      generated: [{ relative: "hprof-mcp.mjs", content: "export default () => {}\n" }, { relative: "host.json", content: "{}\n" }],
      readiness: { ok: true }
    }
    const outcome = await Effect.runPromise(launchProfile(p, replan(f), ["--print", "x"], contribution).pipe(Effect.provide(services)))
    expect(outcome).toEqual({ code: 0, signal: null })
    const observed = JSON.parse(fs.readFileSync(out, "utf8"))
    expect(observed.args).toEqual(["--host-config", path.join(generation, "host.json"), "-e", path.join(generation, "hprof-mcp.mjs"), "--print", "x"])
    expect(observed.literal).toBe("yes")
    expect(fs.readFileSync(path.join(generation, "hprof-mcp.mjs"), "utf8")).toBe("export default () => {}\n")
  })

  test.skipIf(process.platform === "win32")("Effect interruption kills the child, releases the lock once and restores signal listeners", async () => {
    const f = fixture(); const pidFile = path.join(f.root, "child.pid")
    native(f, `(await import('node:fs')).writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));setInterval(()=>{},1000);`)
    const p = await current(f); const lock = path.join(p.privateRoot, "..", ".lock")
    let lockRemovals = 0; let lockCreates = 0
    const counting = Layer.merge(BunServices.layer, layer({ fs: {
      remove: (file, options) => { if (file === lock) lockRemovals++; return realFs.remove(file, options) },
      writeFile: (file, data, options) => { if (file === lock) lockCreates++; return realFs.writeFile(file, data, options) }
    } }))
    const before = FORWARDED_SIGNALS.map((signal) => process.listenerCount(signal))
    const exit = await Effect.runPromise(Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(launchProfile(p, replan(f), []).pipe(Effect.provide(counting)))
      while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, "utf8") === "") yield* Effect.sleep("20 millis")
      expect(FORWARDED_SIGNALS.map((signal) => process.listenerCount(signal))).toEqual([1, 1, 1])
      return yield* Effect.andThen(Fiber.interrupt(fiber), Fiber.await(fiber))
    }))
    expect(Exit.hasInterrupts(exit)).toBe(true)
    const pid = Number(fs.readFileSync(pidFile, "utf8"))
    expect(() => process.kill(pid, 0)).toThrow()
    // One lock hold (apply + lease registration), released exactly once; the lease released too.
    expect(fs.existsSync(lock)).toBe(false); expect([lockCreates, lockRemovals]).toEqual([1, 1])
    expect(fs.readdirSync(path.join(path.dirname(lock), "leases"))).toEqual([])
    expect(FORWARDED_SIGNALS.map((signal) => process.listenerCount(signal))).toEqual(before)
  })

  test("a missing native executable is a value-safe launch failure that releases the lock", async () => {
    const f = fixture(); f.data.targets.pi = { executable: path.join(f.root, "absent-pi"), env: [] }; f.save()
    const r = runSync(["run", f.file, "dev", "pi", "strict", "--", "--print", "SECRET-PROMPT"])
    expect(r).toEqual({ status: 1, signal: null, stdout: "", stderr: "hprof: error[LAUNCH_SPAWN_FAILED]: native launch failed: NotFound\n" })
    expect(fs.existsSync(path.join((await current(f)).privateRoot, "..", ".lock"))).toBe(false)
  })
})
