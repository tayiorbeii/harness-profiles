import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { parse } from "yaml"
import { splitManifest } from "../../../src/domain/bindings.ts"
import { fixture } from "../domain/fixture.ts"

const script = path.resolve(import.meta.dir, "../../../scripts/agy-agents.ts")
const world = () => {
  const f = fixture()
  const agents = path.join(f.root, "native", "agents")
  const cli = (...args: string[]) => Bun.spawnSync([
    process.execPath, script, "--manifest", f.file, "--agents-dir", agents, ...args
  ], { env: { ...process.env, HPROF_BINDINGS: "" }, stdout: "pipe", stderr: "pipe" })
  return { f, agents, cli }
}

test("exports resolved skill paths without changing sources, then re-syncs idempotently", () => {
  const { f, agents, cli } = world()
  const source = fs.readFileSync(f.file)
  const preview = cli("--all", "--dry-run")
  expect(preview.exitCode, preview.stderr.toString()).toBe(0)
  expect(fs.existsSync(agents)).toBe(false)
  const first = cli("--all")
  expect(first.exitCode, first.stderr.toString()).toBe(0)
  const target = path.join(agents, "dev.md")
  const bytes = fs.readFileSync(target, "utf8")
  const metadata = parse(bytes.split("---\n")[1]!)
  expect(metadata).toEqual({
    name: "dev", description: "Develop deliberately", mainAgent: true, subagent: false,
    // Omitting `tools` leaves the agent with agy's read-only default set: no shell, edit or write.
    tools: ["read_file", "edit_file", "write_file", "run_command", "manage_task", "search_web"],
    skills: [path.join(f.root, "authored", "alpha"), path.join(f.root, "managed", "gamma")]
  })
  expect(bytes).not.toContain(path.join(f.root, "manual", "beta"))
  expect(fs.readFileSync(f.file)).toEqual(source)
  expect(fs.readdirSync(agents)).toEqual(["dev.md"])
  const before = fs.statSync(target).mtimeMs
  expect(cli("--all").stdout.toString()).toContain("unchanged")
  expect(fs.statSync(target).mtimeMs).toBe(before)
  f.data.profiles.dev.exclude.push("gamma")
  f.save()
  expect(cli("--profile", "dev").exitCode).toBe(0)
  expect(fs.readFileSync(target, "utf8")).not.toContain(path.join(f.root, "managed", "gamma"))
})

test("refreshes an agent exported without tools so re-exported agents get a shell", () => {
  const { agents, cli } = world()
  expect(cli("--all").exitCode).toBe(0)
  const target = path.join(agents, "dev.md")
  // Rebuild the file the previous exporter wrote: same body without `tools`, with a valid ownership marker.
  const body = fs.readFileSync(target, "utf8").replace(/\n<!-- hprof-agy v1 sha256:[a-f0-9]{64} -->\n$/, "")
    .replace(/^tools:\n(?:  - .+\n)+/m, "")
  expect(body).not.toContain("run_command")
  const digest = new Bun.CryptoHasher("sha256").update(body).digest("hex")
  fs.writeFileSync(target, `${body}\n<!-- hprof-agy v1 sha256:${digest} -->\n`)
  const refreshed = cli("--all")
  expect(refreshed.exitCode, refreshed.stderr.toString()).toBe(0)
  expect(refreshed.stdout.toString()).toContain("wrote")
  expect(parse(fs.readFileSync(target, "utf8").split("---\n")[1]!).tools).toContain("run_command")
})

test("preflights the whole selection and refuses existing, edited or symlinked native agents", () => {
  const { f, agents, cli } = world()
  f.data.profiles.other = { ...f.data.profiles.dev }
  f.save()
  fs.mkdirSync(agents, { recursive: true })
  const other = path.join(agents, "other.md")
  fs.writeFileSync(other, "User-owned agent\n")
  const conflict = cli("--all")
  expect(conflict.exitCode).toBe(1)
  expect(conflict.stderr.toString()).toContain("unowned or modified")
  expect(fs.existsSync(path.join(agents, "dev.md"))).toBe(false)
  expect(fs.readFileSync(other, "utf8")).toBe("User-owned agent\n")
  fs.unlinkSync(other)
  expect(cli("--all").exitCode).toBe(0)
  fs.appendFileSync(other, "A local edit\n")
  expect(cli("--all").exitCode).toBe(1)
  fs.unlinkSync(other)
  fs.symlinkSync(f.file, other)
  expect(cli("--all").exitCode).toBe(1)
})

test.skipIf(process.platform === "win32")("T3 shims preserve native probes and scope ACP profile selection without touching auth", () => {
  const { f, agents, cli } = world()
  const bin = path.join(f.root, "T3 bin")
  const native = path.join(f.root, "native agy's tool")
  const record = path.join(f.root, "argv.json")
  expect(cli("--all", "--t3-bin-dir", bin, "--agy-bin", native).exitCode).toBe(1)
  expect(fs.existsSync(agents)).toBe(false)
  fs.writeFileSync(native, `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ARGV_FILE, JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), marker:process.env.MARKER})); console.log('native-result');\n`, { mode: 0o700 })
  const prepared = cli("--all", "--t3-bin-dir", bin, "--agy-bin", native)
  expect(prepared.exitCode, prepared.stderr.toString()).toBe(0)
  const shim = path.join(bin, "dev", "agy")
  const root = path.join(f.root, "T3 profile")
  const run = (...args: string[]) => Bun.spawnSync([shim, ...args], {
    cwd: f.root, env: { ...process.env, GEMINI_HOME: path.join(f.root, "wrong-root"), ARGV_FILE: record, MARKER: "kept" },
    stdout: "pipe", stderr: "pipe"
  })
  expect(run("--version").stdout.toString()).toBe("native-result\n")
  expect(JSON.parse(fs.readFileSync(record, "utf8")).args).toEqual(["--version"])
  expect(fs.existsSync(root)).toBe(false)
  expect(run("acp", "--help").stdout.toString()).toBe("native-result\n")
  expect(JSON.parse(fs.readFileSync(record, "utf8")).args).toEqual(["acp", "--help"])
  expect(fs.existsSync(path.join(f.root, "wrong-root"))).toBe(false)
  const session = run("acp", "--gemini-dir", root, "--app-data-dir", "antigravity-acp")
  expect(session.exitCode, session.stderr.toString()).toBe(0)
  expect(JSON.parse(fs.readFileSync(record, "utf8"))).toEqual({
    args: ["acp", "--gemini-dir", root, "--app-data-dir", "antigravity-acp", "--agent", "dev"], cwd: f.root, marker: "kept"
  })
  const link = path.join(root, "config", "agents", "dev.md")
  expect(fs.readlinkSync(link)).toBe(path.join(agents, "dev.md"))
  expect(fs.readdirSync(root)).toEqual(["config"])
  expect(run("acp", `--gemini-dir=${root}`).exitCode).toBe(0)
  expect(cli("--all", "--t3-bin-dir", bin, "--agy-bin", native).stdout.toString()).not.toContain("wrote")
  fs.unlinkSync(link)
  fs.writeFileSync(link, "Native user agent")
  expect(run("acp", "--gemini-dir", root).exitCode).toBe(1)
  expect(fs.readFileSync(link, "utf8")).toBe("Native user agent")
  fs.appendFileSync(shim, "# local change\n")
  expect(cli("--all", "--t3-bin-dir", bin, "--agy-bin", native).exitCode).toBe(1)
})

test("refuses folder-name collisions, unsupported MCP grants, and invalid profile selections without writes", () => {
  const { f, agents, cli } = world()
  expect(cli("--profile", "missing").exitCode).toBe(1)
  fs.mkdirSync(path.join(agents, "dev"), { recursive: true })
  fs.writeFileSync(path.join(agents, "dev", "agent.md"), "Native folder agent")
  expect(cli("--all").exitCode).toBe(1)
  expect(fs.existsSync(path.join(agents, "dev.md"))).toBe(false)
  fs.rmSync(agents, { recursive: true })
  f.data.profiles.dev.mcp = { add: ["docs"], exclude: [] }
  f.save()
  expect(cli("--all").stderr.toString()).toContain("MCP")
  expect(fs.existsSync(agents)).toBe(false)
})

test.skipIf(process.platform === "win32")("exports a hook folder per profile, loads it in the T3 shim, and empties it when grants go", () => {
  const { f, agents, cli } = world()
  const bin = path.join(f.root, "bin")
  const hookDir = path.join(path.dirname(agents), "hprof-hooks", "dev")
  const hookFile = path.join(hookDir, ".agents", "hooks.json")
  const record = path.join(f.root, "argv.json")
  const native = path.join(f.root, "native-agy")
  fs.writeFileSync(native, `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ARGV_FILE, JSON.stringify(process.argv.slice(2)))\n`, { mode: 0o700 })
  const acp = () => {
    const r = Bun.spawnSync([path.join(bin, "dev", "agy"), "acp", "--gemini-dir", path.join(f.root, "T3")], {
      env: { ...process.env, ARGV_FILE: record }, stdout: "pipe", stderr: "pipe"
    })
    return r.exitCode === 0 ? JSON.parse(fs.readFileSync(record, "utf8")) as Array<string> : undefined
  }
  f.data.version = 2
  f.data.hooks = {
    definitions: {
      guard: { agent: "antigravity", event: "PreToolUse", matcher: "run_command", command: process.execPath, args: ["it's"] },
      other: { agent: "codex", event: "Stop", command: "/does/not/exist" }
    },
    base: ["guard", "other"]
  }
  f.save()
  const exported = () => cli("--all", "--t3-bin-dir", bin, "--agy-bin", native)
  const first = exported()
  expect(first.exitCode, first.stderr.toString()).toBe(0)
  expect(first.stdout.toString()).toContain(`--add-dir`)
  const [spec] = Object.values(JSON.parse(fs.readFileSync(hookFile, "utf8")))
  expect(spec).toEqual({ PreToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: `'${process.execPath}' 'it'\\''s'` }] }] })
  expect(acp()?.slice(-4)).toEqual(["--agent", "dev", "--add-dir", hookDir])
  expect(exported().stdout.toString()).not.toContain("wrote")

  // A portable manifest keeps the executable path only in the local bindings.
  const { portable, bindings } = splitManifest(f.data, "fixture")
  fs.writeFileSync(f.file, JSON.stringify(portable))
  f.write("bindings.json", JSON.stringify(bindings))
  const bound = Bun.spawnSync([process.execPath, script, "--manifest", f.file, "--agents-dir", agents, "--all"], {
    env: { ...process.env, HPROF_BINDINGS: path.join(f.root, "bindings.json"), HPROF_HOST: "fixture" }, stdout: "pipe", stderr: "pipe"
  })
  expect(bound.exitCode, bound.stderr.toString()).toBe(0)
  expect(bound.stdout.toString()).not.toContain("wrote")
  f.save()

  const kept = fs.readFileSync(hookFile, "utf8")
  fs.appendFileSync(hookFile, "\n")
  expect(exported().stderr.toString()).toContain("unowned or modified")
  fs.writeFileSync(hookFile, kept)

  f.data.profiles.dev.hooks = { add: [], exclude: ["guard"] }
  f.save()
  expect(exported().exitCode).toBe(0)
  expect(fs.readFileSync(hookFile, "utf8")).toBe("{}\n")
  expect(acp()).not.toContain("--add-dir")
})
