// scripts/package.ts may replace only its own previous output, never a same-named user directory/archive.
import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import pkg from "../../../package.json" with { type: "json" }

const repo = path.resolve(import.meta.dir, "../../..")
const dirs: Array<string> = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })
const name = `hprof-${pkg.version}-${process.platform}-${process.arch}`
const packageInto = (out: string) => Bun.spawnSync([process.execPath, path.join(repo, "scripts/package.ts"), "--out", out], { cwd: repo, stdout: "pipe", stderr: "pipe" })

describe("package output", () => {
  test("refuses to delete a pre-existing directory or archive it did not produce; replaces its own output", () => {
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-package-")))
    dirs.push(out)
    fs.mkdirSync(path.join(out, name, "user-notes"), { recursive: true })
    fs.writeFileSync(path.join(out, name, "user-notes", "important.txt"), "USER\n")
    fs.writeFileSync(path.join(out, `${name}.tar.gz`), "USER ARCHIVE\n")
    const refused = packageInto(out)
    expect(refused.exitCode).not.toBe(0)
    expect(fs.readFileSync(path.join(out, name, "user-notes", "important.txt"), "utf8")).toBe("USER\n")
    expect(fs.readFileSync(path.join(out, `${name}.tar.gz`), "utf8")).toBe("USER ARCHIVE\n")
    fs.rmSync(path.join(out, name), { recursive: true }); fs.rmSync(path.join(out, `${name}.tar.gz`))
    expect(packageInto(out).exitCode).toBe(0)
    const first = fs.readFileSync(path.join(out, name, "BUILD.json"), "utf8")
    expect(packageInto(out).exitCode).toBe(0) // its own previous output is replaced
    expect(JSON.parse(fs.readFileSync(path.join(out, name, "BUILD.json"), "utf8")).binary.sha256).toBe(JSON.parse(first).binary.sha256)
  }, 120_000)

  test("a user directory holding only the package's file names and a hand-written marker is not its output", () => {
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-package-")))
    dirs.push(out)
    const dir = path.join(out, name)
    fs.mkdirSync(dir)
    const user: Record<string, string> = { hprof: "USER BINARY\n", "NOTICES.md": "user notes\n", "BUILD.json": '{"program":"hprof"}\n', SHA256SUMS: "user sums\n" }
    for (const [file, text] of Object.entries(user)) fs.writeFileSync(path.join(dir, file), text)
    fs.writeFileSync(path.join(out, `${name}.tar.gz`), "USER ARCHIVE\n")
    expect(packageInto(out).exitCode).not.toBe(0)
    for (const [file, text] of Object.entries(user)) expect(fs.readFileSync(path.join(dir, file), "utf8")).toBe(text)
    expect(fs.readFileSync(path.join(out, `${name}.tar.gz`), "utf8")).toBe("USER ARCHIVE\n")
  }, 120_000)

  test("an archive with the package's entry names but other contents is not replaced", () => {
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-package-")))
    dirs.push(out)
    expect(packageInto(out).exitCode).toBe(0)
    // A different archive that lists exactly the same entries (e.g. a user's or a stale build's).
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-package-other-")))
    dirs.push(other)
    fs.mkdirSync(path.join(other, name))
    for (const file of fs.readdirSync(path.join(out, name))) fs.writeFileSync(path.join(other, name, file), `other ${file}\n`)
    const archive = path.join(out, `${name}.tar.gz`)
    fs.rmSync(archive)
    const archived = Bun.spawnSync(["tar", "-czf", path.relative(other, archive), name], { cwd: other, stdout: "pipe", stderr: "pipe" })
    expect(archived.exitCode, archived.stderr.toString()).toBe(0)
    const before = fs.readFileSync(archive)
    const r = packageInto(out)
    expect(r.exitCode).not.toBe(0)
    expect(r.stderr.toString()).toMatch(/refusing to replace .*\.tar\.gz/)
    expect(fs.readFileSync(archive)).toEqual(before)
  }, 120_000)
})
