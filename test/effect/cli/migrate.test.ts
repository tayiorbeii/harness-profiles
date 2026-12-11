// Phase 8 / E16: explicit v1 -> v2 migration through the public CLI seam.
import { describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fixture } from "../domain/fixture.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")
const hprof = (...args: Array<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const tree = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as Array<string>).sort().map((f) => {
    const full = path.join(dir, f)
    const st = fs.lstatSync(full)
    return [f, st.isSymbolicLink() ? `-> ${fs.readlinkSync(full)}` : st.isDirectory() ? "<dir>" : fs.readFileSync(full, "utf8"), st.mode]
  })

/** v1 fixture with two profiles; `dev` has an existing private identity incl. a user-created link. */
const legacy = () => {
  const f = fixture()
  f.data.profiles.ops = { purpose: "Operate", cwd: path.join(f.root, "work"), add: [], exclude: [] }
  f.save()
  const priv = path.join(f.data.stateRoot, "profiles", "dev", "pi", "native")
  fs.mkdirSync(path.join(priv, "sessions"), { recursive: true })
  fs.writeFileSync(path.join(priv, "auth.json"), "PRIVATE-SECRET-NEVER-READ", { mode: 0o600 })
  fs.writeFileSync(path.join(f.root, "user-models.json"), "{}")
  fs.symlinkSync(path.join(f.root, "user-models.json"), path.join(priv, "models.json"))
  fs.writeFileSync(path.join(priv, "sessions", "s1.jsonl"), "PRIVATE-TRANSCRIPT")
  return { ...f, priv }
}

describe("v1 -> v2 migration", () => {
  test("preview is read-only, keeps every profile isolated by default and classifies private state by kind", () => {
    const f = legacy()
    const manifestBefore = fs.readFileSync(f.file)
    const stateBefore = tree(f.data.stateRoot)
    const r = hprof("migrate", f.file, "--json")
    expect(r.status).toBe(0)
    const preview = JSON.parse(r.stdout)
    expect(preview.profiles.map((p: any) => [p.id, p.identity])).toEqual([["dev", "isolated"], ["ops", "isolated"]])
    expect(preview.profiles[0].existingPrivateState).toEqual({ "auth.json": "file", "models.json": "symlink", "mcp-auth.json": "absent", sessions: "directory" })
    expect(preview.profiles[0].reason).toMatch(/existing private identity is present and is preserved/)
    expect(preview.migrated.version).toBe(2)
    expect(preview.migrated.profiles.dev.native).toEqual({ pi: { identity: "isolated" } })
    expect(r.stdout).not.toContain("PRIVATE-SECRET")
    expect(r.stdout).not.toContain("PRIVATE-TRANSCRIPT")
    expect(fs.readFileSync(f.file)).toEqual(manifestBefore)
    expect(tree(f.data.stateRoot)).toEqual(stateBefore)
  })

  test("explicit adoption writes a NEW v2 file only with the reviewed preview id; originals untouched; cutback is the v1 file", () => {
    const f = legacy()
    const manifestBefore = fs.readFileSync(f.file)
    const stateBefore = tree(f.data.stateRoot)
    const preview = JSON.parse(hprof("migrate", f.file, "--adopt-shared", "dev", "--json").stdout)
    expect(preview.profiles.find((p: any) => p.id === "dev").identity).toBe("shared")
    expect(preview.profiles.find((p: any) => p.id === "dev").reason).toMatch(/existing private auth.json stays in place, unused and unmodified/)
    expect(preview.profiles.find((p: any) => p.id === "ops").identity).toBe("isolated")
    const out = path.join(f.root, "profiles.v2.json")
    // No preview id, wrong id, in-place target: all refused, nothing written.
    expect(hprof("migrate", f.file, "--adopt-shared", "dev", "--write", out).stderr).toContain("MIGRATE_STALE_PREVIEW")
    expect(hprof("migrate", f.file, "--adopt-shared", "dev", "--write", out, "--expect", "0".repeat(64)).stderr).toContain("MIGRATE_STALE_PREVIEW")
    // A preview made without the adoption does not authorize writing one with it.
    const plain = JSON.parse(hprof("migrate", f.file, "--json").stdout)
    expect(hprof("migrate", f.file, "--adopt-shared", "dev", "--write", out, "--expect", plain.previewId).stderr).toContain("MIGRATE_STALE_PREVIEW")
    expect(hprof("migrate", f.file, "--adopt-shared", "dev", "--write", f.file, "--expect", preview.previewId).stderr).toContain("MIGRATE_IN_PLACE")
    expect(fs.existsSync(out)).toBe(false)
    const written = hprof("migrate", f.file, "--adopt-shared", "dev", "--write", out, "--expect", preview.previewId, "--json")
    expect(written.status).toBe(0)
    expect(JSON.parse(written.stdout).cutback).toContain(f.file)
    if (process.platform !== "win32") expect(fs.statSync(out).mode & 0o777).toBe(0o600)
    const v2 = JSON.parse(fs.readFileSync(out, "utf8"))
    expect(v2).toEqual(preview.migrated)
    expect(hprof("validate", out).status).toBe(0)
    // Second write refuses to overwrite.
    expect(hprof("migrate", f.file, "--adopt-shared", "dev", "--write", out, "--expect", preview.previewId).stderr).toContain("MIGRATE_OUTPUT_EXISTS")
    expect(fs.readFileSync(f.file)).toEqual(manifestBefore)
    expect(tree(f.data.stateRoot)).toEqual(stateBefore)
    // Migrating a v2 manifest or naming an unknown profile is refused.
    expect(hprof("migrate", out).stderr).toContain("MIGRATE_NOT_V1")
    expect(hprof("migrate", f.file, "--adopt-shared", "nope").stderr).toContain("MIGRATE_UNKNOWN_PROFILE")
  })

  test("the preview id changes when private identity state changes after review", () => {
    const f = legacy()
    const preview = JSON.parse(hprof("migrate", f.file, "--json").stdout)
    fs.rmSync(path.join(f.priv, "auth.json"))
    const r = hprof("migrate", f.file, "--write", path.join(f.root, "v2.json"), "--expect", preview.previewId)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain("MIGRATE_STALE_PREVIEW")
  })
})
