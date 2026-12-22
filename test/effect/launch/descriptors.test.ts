// Exported descriptors must actually execute: from source, and from a renamed
// standalone artifact with the source tree unreadable (macOS sandbox-exec).
import { afterAll, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fixture } from "../domain/fixture.ts"
import { repo } from "../views/helpers.ts"
import { cliEnvironment, native, runSync } from "./helpers.ts"

const OBSERVE = "console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}));process.exitCode=5;"
const execute = (descriptor: { executable: string; argv: ReadonlyArray<string>; cwd: string }, wrapper: ReadonlyArray<string> = []) => {
  const r = Bun.spawnSync([...wrapper, descriptor.executable, ...descriptor.argv], { cwd: descriptor.cwd, env: cliEnvironment(), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}

const temps: Array<string> = []
afterAll(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }) })
const temp = (prefix: string) => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); temps.push(dir); return dir }

describe("descriptors execute", () => {
  test("source-mode harness descriptor runs the profile through hprof run", () => {
    const f = fixture(); native(f, OBSERVE)
    const d = JSON.parse(runSync(["harness", f.file, "dev", "pi", "strict", "herdr", "rpc", "--json"]).stdout)
    expect(d.shell).toBe(false); expect(d.argv).toContain("run")
    const r = execute(d)
    expect(r.status).toBe(5); expect(r.stderr).toBe("")
    const observed = JSON.parse(r.stdout)
    expect(observed.args.slice(-3)).toEqual(["--mode", "rpc", "--no-session"])
    expect(observed.cwd).toBe(fs.realpathSync(f.data.profiles.dev.cwd))
  })

  test.skipIf(process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec"))(
    "standalone instructions descriptor runs from a renamed artifact with the source tree unreadable",
    () => {
      const build = path.join(temp("hprof-build-"), "hprof")
      const built = Bun.spawnSync([process.execPath, path.join(repo, "scripts/build.ts"), "--outfile", build], { stdout: "pipe", stderr: "pipe" })
      expect(built.exitCode).toBe(0)
      const binary = path.join(temp("hprof-relocated-"), "curated-launcher")
      fs.copyFileSync(build, binary); fs.chmodSync(binary, 0o755)
      const sandbox = path.join(temp("hprof-sandbox-"), "deny-source.sb")
      fs.writeFileSync(sandbox, `(version 1)(allow default)(deny file-read* (subpath ${JSON.stringify(repo)}))`)
      const hidden = ["/usr/bin/sandbox-exec", "-f", sandbox]
      // Control: the sandbox really hides the source tree from a source-mode run.
      const f = fixture(); native(f, OBSERVE)
      // Bounded: a hang here (e.g. an executable entry re-exec'ing itself) must fail fast, not wedge the suite.
      const control = Bun.spawnSync([...hidden, process.execPath, path.join(repo, "src/main.ts"), "--version"], { cwd: f.root, stdout: "pipe", stderr: "pipe", timeout: 20_000 })
      expect(control.signalCode).toBeUndefined()
      expect(control.exitCode).not.toBe(0)
      const exported = Bun.spawnSync([...hidden, binary, "instructions", f.file], { cwd: f.root, stdout: "pipe", stderr: "pipe" })
      expect(exported.stderr.toString()).toBe("")
      expect(exported.exitCode).toBe(0)
      const block = /### pi \(strict\)\n```json\n([\s\S]*?)\n```/.exec(exported.stdout.toString())
      const descriptor = JSON.parse(block![1]!)
      expect(descriptor).toMatchObject({ executable: binary, shell: false })
      expect(descriptor.argv.slice(0, 1)).toEqual(["run"])
      const r = execute({ ...descriptor, argv: [...descriptor.argv, "--print", "a & b"] }, hidden)
      expect(r.stderr).toBe(""); expect(r.status).toBe(5)
      expect(JSON.parse(r.stdout).args.slice(-2)).toEqual(["--print", "a & b"])
    },
    120_000
  )
})
