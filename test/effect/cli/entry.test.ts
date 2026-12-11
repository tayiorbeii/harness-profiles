// v0.1 baseline #19: the CLI entry runs when invoked through a directory link
// (npm bins/alias paths). The source entry is `src/main.ts` (bun shebang, the
// package `bin`); the compiled equivalent is covered by standalone.test.ts.
import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const repo = path.resolve(import.meta.dir, "../../..")
const dirs: Array<string> = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

describe("source entry", () => {
  test("runs when invoked through a directory link", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hprof-alias-")); dirs.push(dir)
    const alias = path.join(dir, "linked-package")
    fs.symlinkSync(repo, alias, process.platform === "win32" ? "junction" : "dir")
    const viaBun = Bun.spawnSync([process.execPath, path.join(alias, "src/main.ts"), "--help"], { cwd: dir, stdout: "pipe", stderr: "pipe" })
    expect(viaBun.exitCode).toBe(0); expect(viaBun.stdout.toString()).toMatch(/hprof <subcommand>/)
    expect(fs.readFileSync(path.join(repo, "src/main.ts"), "utf8").startsWith("#!/usr/bin/env bun\n")).toBe(true)
    // Not committed executable: Bun execs an executable entry it cannot read via its shebang, which
    // recurses (`bun main.ts` -> shebang -> `bun main.ts` ...). Package managers set +x on install.
    if (process.platform !== "win32") expect(fs.statSync(path.join(repo, "src/main.ts")).mode & 0o111).toBe(0)
  })
})
