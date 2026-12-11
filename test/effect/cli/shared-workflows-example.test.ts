import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import example from "../../../examples/shared-workflows.json"
import { fixture } from "../domain/fixture.ts"
import { main, native } from "../launch/helpers.ts"

const world = () => {
  const f = fixture()
  for (const name of ["research", "planning", "review"]) f.skill(`manual/${name}`)
  const data = structuredClone(example)
  data.stateRoot = path.join(f.root, "example-state")
  data.sources.approved.root = path.join(f.root, "manual")
  // Planning may inspect this fake native's version, but must not start a model session.
  native(f, `if (process.argv.includes('--version')) console.log('2.1.339 (Claude Code)'); else process.exit(99);`, "claude")
  data.targets.claude = f.data.targets.claude
  const home = path.join(f.root, "home")
  fs.mkdirSync(home)
  const save = () => fs.writeFileSync(f.file, JSON.stringify(data))
  save()
  const cli = (...args: string[]) => {
    const { CLAUDE_CONFIG_DIR: _claude, HPROF_BINDINGS: _bindings, ...env } = process.env
    const r = Bun.spawnSync([process.execPath, main, ...args], {
      cwd: f.root, env: { ...env, HOME: home, HPROF_CONFIG: path.join(f.root, "registration.json") },
      stdin: "ignore", stdout: "pipe", stderr: "pipe"
    })
    expect(r.exitCode, r.stderr.toString()).toBe(0)
    return JSON.parse(r.stdout.toString())
  }
  return { f, data, save, cli }
}

test("optional example validates and resolves shared skills, specialist additions, and explicit exclusions", () => {
  const { f, data, save, cli } = world()
  Object.assign(data.profiles, { future: { purpose: "Another specialty", cwd: ".", add: [], exclude: [] } })
  save()
  const before = fs.readFileSync(f.file)
  cli("validate", f.file, "--json")
  for (const [profile, expected] of Object.entries({
    default: ["planning", "research"],
    reviewer: ["planning", "research", "review"],
    "focused-review": ["research", "review"],
    future: ["planning", "research"]
  })) {
    const resolved = cli("resolve", f.file, profile, "--json")
    expect(resolved.selected.map((skill: { id: string }) => skill.id)).toEqual(expected)
    expect(resolved.selected.every((skill: { path: string }) => skill.path.startsWith(data.sources.approved.root + path.sep))).toBe(true)
  }
  expect(fs.readFileSync(f.file)).toEqual(before)
  expect(fs.existsSync(data.stateRoot)).toBe(false)
})

test("optional example keeps Claude permission bypass off and creates no runtime state", () => {
  const { f, data, cli } = world()
  const plan = cli("plan", f.file, "reviewer", "claude", "degraded", "--json")
  expect(data.native.claude.dangerouslySkipPermissions).toBe(false)
  expect(plan.nativeContext.dangerouslySkipPermissions).toBe(false)
  expect(plan.launch.args).not.toContain("--dangerously-skip-permissions")
  expect(plan.selected.map((skill: { id: string }) => skill.id)).toEqual(["planning", "research", "review"])
  expect(fs.existsSync(data.stateRoot)).toBe(false)
})
