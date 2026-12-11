import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { fixture } from "../domain/fixture.ts"
import { main, native } from "../launch/helpers.ts"

const world = (sharedDefault?: boolean, profileOverride?: boolean, version = "2.1.339") => {
  const f = fixture()
  f.data.version = 2
  if (sharedDefault !== undefined) f.data.native = { claude: { dangerouslySkipPermissions: sharedDefault } }
  if (profileOverride !== undefined) f.data.profiles.dev.native = { claude: { dangerouslySkipPermissions: profileOverride } }
  native(f, `if(process.argv.includes('--version')) console.log(${JSON.stringify(version + " (Claude Code)")}); else console.log(JSON.stringify({args:process.argv.slice(2),user:process.env.USER,rootSet:'CLAUDE_CONFIG_DIR' in process.env}));`, "claude")
  const home = path.join(f.root, "home")
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true })
  fs.writeFileSync(path.join(home, ".claude/settings.json"), "{}")
  const registration = path.join(f.root, "registration.json")
  fs.writeFileSync(registration, JSON.stringify({ version: 1, manifest: f.file }))
  const cli = (args: string[], tty = false) => {
    const command = [process.execPath, main, ...args]
    if (tty) command.unshift("/usr/bin/script", "-q", "/dev/null")
    // The ordinary Claude root comes from the invoking environment; start from none (e.g. inside a Claude session).
    const { CLAUDE_CONFIG_DIR: _ordinaryRoot, ...inherited } = process.env
    const r = Bun.spawnSync(command, { cwd: f.root, env: { ...inherited, HOME: home, USER: "fixture-account", HPROF_CONFIG: registration }, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }
  }
  return { f, cli }
}

test("Claude accepts explicit skip-permissions in both named-launch spellings", () => {
  for (const tail of [["--dangerously-skip-permissions"], ["--", "--dangerously-skip-permissions"]]) {
    const { cli } = world()
    const r = cli(["dev", "claude", ...tail])
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out).args).toContain("--dangerously-skip-permissions")
  }
})

test("any Claude release launches with its profile controls; untested ones are named", () => {
  for (const version of ["2.1.340", "3.0.0", "10.0.0", "1.9.9"]) {
    const { cli } = world(true, undefined, version)
    const r = cli(["dev", "claude"])
    expect(r.code, r.err).toBe(0)
    expect(r.err).toContain(`Claude Code ${version} is not a tested version`)
    const child = JSON.parse(r.out)
    expect(child.args).toContain("--dangerously-skip-permissions")
    expect(child.args).toContain("--strict-mcp-config")
    expect(child.user).toBe("fixture-account")
    expect(child.rootSet).toBe(false)
  }
})

test("Claude defaults remain supervised unless the user explicitly opts in", () => {
  const { cli } = world()
  const r = cli(["dev", "claude"])
  expect(r.code, r.err).toBe(0)
  const child = JSON.parse(r.out)
  expect(child.args).not.toContain("--dangerously-skip-permissions")
  expect(child.user).toBe("fixture-account")
  expect(child.rootSet).toBe(false)
})

test("a user-wide Claude default is inherited and can be overridden per profile", () => {
  for (const [shared, profile, expected] of [[true, undefined, true], [true, false, false], [false, true, true]] as const) {
    const { cli } = world(shared, profile)
    const r = cli(["dev", "claude"])
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out).args.includes("--dangerously-skip-permissions")).toBe(expected)
  }
})

test("the Claude-only top-level flag refuses other harnesses before creating a view", () => {
  const { f, cli } = world()
  const r = cli(["dev", "pi", "--dangerously-skip-permissions"])
  expect(r.code).not.toBe(0)
  expect(r.err).toContain("LAUNCH_FLAG_REFUSED")
  expect(fs.existsSync(f.data.stateRoot)).toBe(false)
})

test("non-interactive Claude launches keep native stdout clean and omit the scope note", () => {
  const { cli } = world()
  const r = cli(["dev", "claude", "--", "--print", "probe", "--output-format", "json"])
  expect(r.code, r.err).toBe(0)
  expect(JSON.parse(r.out).args).toContain("--print")
  expect(r.err).not.toContain("CLAUDE_SKILL_SCOPE")
  expect(r.out).not.toContain("Available skills")
})

test.skipIf(process.platform !== "darwin")("interactive Claude shows a positive profile heading and every available skill", () => {
  const { cli } = world()
  const r = cli(["dev", "claude"], true)
  expect(r.code, r.err).toBe(0)
  expect(r.out).toContain("✓ dev · Claude")
  expect(r.out).toContain("Available skills (2): alpha, gamma")
  expect(r.out + r.err).not.toContain("CLAUDE_SKILL_SCOPE")
  expect(r.out + r.err).not.toContain("warning[")
  expect(r.out + r.err).not.toContain("\u001b[31m")
  const machine = cli(["dev", "claude", "--", "--print", "probe", "--output-format", "json"], true)
  expect(machine.code, machine.err).toBe(0)
  expect(machine.out).not.toContain("Available skills")
})
