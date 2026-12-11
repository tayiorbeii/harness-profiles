// Phase 6 criterion 5: explicit legacy transition. Every v0.1 command form from the old
// bundled reference CLI help runs with IDENTICAL
// arguments against a v1 manifest, through the old JS CLI
// and the new Effect CLI on twin fixtures:
// - valid forms keep their status and meaning; results moved from default JSON to `--json`
//   (intentional output change: human by default);
// - ambiguous, removed or changed forms (old `help`/no-args, unknown commands, missing `--`, extra
//   positional arguments the old CLI silently ignored) fail as usage errors BEFORE any write;
// - state written by the v0.1 CLI is handled or refused (typed) by the new CLI, never guessed.
import { afterAll, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { type Fixture, fixture } from "../domain/fixture.ts"
import { v01 } from "../../fixtures/legacy/v01.ts"

const repo = path.resolve(import.meta.dir, "../../..")
const NODE = Bun.which("node")
// The reference CLI is bundled under test/fixtures; initial/shallow checkouts work.
const baseline = v01()
const skip = NODE ? undefined : "node is not on PATH (the reference CLI runs on Node)"
if (skip) console.warn(`[legacy-transition] skipped: ${skip}`)

type Cli = "old" | "new"
const world = () => {
  const f = fixture()
  // A fake native Pi that echoes its argv: launches are observable without a real harness.
  const fake = path.join(f.root, "fake-pi.mjs")
  fs.writeFileSync(fake, "console.log(JSON.stringify(process.argv.slice(2)))\n")
  f.data.targets.pi = { executable: NODE!, prefixArgs: [fake], env: [] }
  f.save()
  fs.mkdirSync(path.join(f.root, "pi-profile"))
  return f
}
// HOME lives OUTSIDE the fixture so runtime caches (e.g. bun's) never show up in footprints.
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-legacy-home-")))
afterAll(() => fs.rmSync(HOME, { recursive: true, force: true }))
const exec = (f: Fixture, cli: Cli, args: ReadonlyArray<string>) => {
  const cmd = cli === "old" ? [NODE!, (baseline as { bin: string }).bin, ...args] : [process.execPath, path.join(repo, "src/main.ts"), ...args]
  const r = Bun.spawnSync(cmd, { cwd: f.root, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH!, HOME } })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const parses = (text: string) => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}
/** Everything a command could write: the state root, the whole fixture tree and the manifest bytes. */
const footprint = (f: Fixture) =>
  (fs.readdirSync(f.root, { recursive: true }) as Array<string>).sort().map((p) => {
    const full = path.join(f.root, p)
    const st = fs.lstatSync(full)
    return `${p}:${st.isSymbolicLink() ? `->${fs.readlinkSync(full)}` : st.isDirectory() ? "dir" : fs.readFileSync(full, "base64")}`
  })

describe.skipIf(skip !== undefined)("v0.1 → Effect CLI legacy transition", () => {
  test("read-only v0.1 forms: same arguments and status; same JSON meaning behind --json (default output is now human)", () => {
    const f = world()
    const pi = path.join(f.root, "pi-profile")
    const forms: Array<[string, Array<string>, "deep" | "plan" | "harness"]> = [
      ["validate", ["validate", f.file], "deep"],
      ["list", ["list", f.file], "deep"],
      ["resolve", ["resolve", f.file, "dev"], "deep"],
      ["plan (defaults)", ["plan", f.file, "dev"], "plan"],
      ["plan (agent, mode)", ["plan", f.file, "dev", "pi", "strict"], "plan"],
      ["harness", ["harness", f.file, "dev", "pi", "strict", "t3"], "harness"],
      ["inspect-pi", ["inspect-pi", f.file, pi], "deep"],
      ["guidance", ["guidance", f.file, "dev"], "deep"]
    ]
    const before = footprint(f)
    for (const [label, args, compare] of forms) {
      const old = exec(f, "old", args)
      const human = exec(f, "new", args)
      const json = exec(f, "new", [...args, "--json"])
      expect([label, old.status, human.status, json.status]).toEqual([label, 0, 0, 0])
      expect([label, parses(old.stdout), parses(human.stdout), parses(json.stdout)]).toEqual([label, true, false, true])
      const a = JSON.parse(old.stdout)
      const b = JSON.parse(json.stdout)
      if (compare === "deep") expect(b).toEqual(a)
      if (compare === "plan") {
        for (const key of ["version", "manifest", "manifestFingerprint", "profile", "agent", "mode", "capability", "stateRoot", "privateRoot", "viewRoot", "cwd", "selected"]) {
          expect([label, key, b[key]]).toEqual([label, key, a[key]])
        }
        // Intentional: v1 plans also describe their (unresolved) native context; plan ids are recomputed.
        expect(b.nativeContext.status).toBe("not-yet-resolved")
      }
      if (compare === "harness") {
        expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort())
        expect([b.surface, b.protocol, b.cwd]).toEqual([a.surface, a.protocol, a.cwd])
        // The descriptor's argv invokes each CLI itself (old: node bin/hprof.js; new: its own self-invocation).
        expect(b.argv.slice(-6)).toEqual(a.argv.slice(-6))
      }
    }
    // instructions is plain text in both.
    const oldText = exec(f, "old", ["instructions", f.file])
    const newText = exec(f, "new", ["instructions", f.file])
    expect([oldText.status, newText.status]).toEqual([0, 0])
    expect(newText.stdout).toContain("dev")
    expect(footprint(f)).toEqual(before)
    // init (creates only the named manifest) keeps its three positional arguments and result.
    const init = (cli: Cli) => {
      const target = path.join(f.root, `init-${cli}.json`)
      const r = exec(f, cli, ["init", target, path.join(f.root, "init-state"), path.join(f.root, "work"), ...(cli === "new" ? ["--json"] : [])])
      expect(r.status).toBe(0)
      return { printed: JSON.parse(r.stdout), written: JSON.parse(fs.readFileSync(target, "utf8")) }
    }
    expect(init("new")).toEqual(init("old"))
  })

  test("mutating v0.1 forms: same arguments, same statuses and native argv on twin fixtures", () => {
    const sequence = (cli: Cli) => {
      const f = world()
      const steps: Array<Array<string>> = [
        ["apply", f.file, "dev", "pi", "strict"],
        ["recover", f.file, "dev", "pi"],
        ["run", f.file, "dev", "pi", "strict", "--", "--print", "literal a b"],
        ["trial", f.file, "dev", "authored", "draft", "--", "--print", "x"],
        ["remove", f.file, "dev", "pi"],
        ["rollback", f.file, "dev", "pi"]
      ]
      const out = steps.map((args) => {
        const r = exec(f, cli, args)
        const argv = args[0] === "run" || args[0] === "trial" ? JSON.parse(r.stdout.trim().split("\n").at(-1)!) : null
        // Native argv with hprof-owned paths reduced to their final segment (trial dirs carry a random id).
        const norm = (a: string) => (a.startsWith(f.root) ? `<root>/…/${path.basename(a).replace(/^trial-[0-9a-f-]{36}$/, "trial-<id>")}` : a)
        return { cmd: args[0], status: r.status, argv: argv?.map(norm) ?? null }
      })
      return out
    }
    const old = sequence("old")
    const now = sequence("new")
    expect(now.map((s) => [s.cmd, s.status])).toEqual(old.map((s) => [s.cmd, s.status]))
    expect(now.find((s) => s.cmd === "run")!.argv).toEqual(old.find((s) => s.cmd === "run")!.argv)
    expect(now.find((s) => s.cmd === "trial")!.argv).toEqual(old.find((s) => s.cmd === "trial")!.argv)
  })

  test("ambiguous, removed or changed forms are usage errors before any write (old behaviour recorded)", () => {
    const f = world()
    const cases: Array<{ label: string; args: Array<string>; old: { status: number; stdout: "help" | "empty" | "json"; writes?: true } }> = [
      { label: "old `help` subcommand", args: ["help"], old: { status: 0, stdout: "help" } },
      { label: "no arguments", args: [], old: { status: 0, stdout: "help" } },
      { label: "unknown command", args: ["bogus", f.file], old: { status: 1, stdout: "empty" } },
      { label: "run without --", args: ["run", f.file, "dev", "pi", "strict"], old: { status: 1, stdout: "empty" } },
      { label: "trial without --", args: ["trial", f.file, "dev", "authored", "draft"], old: { status: 1, stdout: "empty" } },
      { label: "instructions with an extra argument", args: ["instructions", f.file, "extra"], old: { status: 1, stdout: "empty" } },
      { label: "init with missing arguments", args: ["init", f.file], old: { status: 1, stdout: "empty" } },
      // The old CLI silently IGNORED trailing extras; one of these even mutated. Now refused.
      { label: "plan with an extra positional", args: ["plan", f.file, "dev", "pi", "strict", "extra"], old: { status: 0, stdout: "json" } },
      { label: "apply with an extra positional", args: ["apply", f.file, "dev", "pi", "strict", "extra"], old: { status: 0, stdout: "json", writes: true } }
    ]
    for (const c of cases) {
      const before = footprint(f)
      const r = exec(f, "new", c.args)
      expect([c.label, r.status, r.stdout]).toEqual([c.label, 2, ""])
      expect(r.stderr.length).toBeGreaterThan(0)
      expect([c.label, footprint(f)]).toEqual([c.label, before])
      expect(fs.existsSync(f.data.stateRoot)).toBe(false)
      // Record what v0.1 did with the same argv (on a twin, so its writes cannot mask ours).
      const twin = world()
      const args = c.args.map((a) => a.replace(f.root, twin.root))
      const twinBefore = footprint(twin)
      const old = exec(twin, "old", args)
      expect([c.label, old.status]).toEqual([c.label, c.old.status])
      // Negative control for the no-write check: v0.1 guessed `apply … extra` into a mutation.
      expect([c.label, JSON.stringify(footprint(twin)) !== JSON.stringify(twinBefore)]).toEqual([c.label, c.old.writes === true])
      expect([c.label, c.old.stdout === "json" ? parses(old.stdout) : c.old.stdout === "help" ? old.stdout.startsWith("hprof init") : old.stdout === ""]).toEqual([c.label, true])
    }
    // `--help` stays a successful help request on stdout.
    const help = exec(f, "new", ["--help"])
    expect([help.status, help.stderr]).toEqual([0, ""])
    expect(help.stdout).toContain("USAGE")
  })

  test("state written by the v0.1 CLI is handled by the new CLI or refused with a typed error and no change", () => {
    for (const [args, expected] of [
      [["remove"], { status: 0, changes: true }],
      [["recover"], { status: 0, changes: false }],
      [["rollback"], { status: 1, changes: false, code: "VIEW_NO_PREVIOUS" }],
      [["apply", "strict"], { status: 0, changes: true }],
      [["run", "strict", "--", "x"], { status: 0, changes: true }]
    ] as const) {
      const f = world()
      expect(exec(f, "old", ["apply", f.file, "dev", "pi", "strict"]).status).toBe(0)
      const before = footprint(f)
      const [cmd, ...rest] = args
      const r = exec(f, "new", [cmd, f.file, "dev", "pi", ...rest])
      expect([cmd, r.status]).toEqual([cmd, expected.status])
      if ("code" in expected) expect(r.stderr).toContain(`error[${expected.code}]`)
      expect([cmd, JSON.stringify(footprint(f)) !== JSON.stringify(before)]).toEqual([cmd, expected.changes])
    }
  })
})

if (skip !== undefined) test.skip(`legacy transition skipped: ${skip}`, () => {})
