// Manifest v2 wiring of the MCP fragments: version gating, cross-field MCP
// rules surfaced at load time, and the read-only plan's MCP section.
import { BunServices } from "@effect/platform-bun"
import { describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { loadManifest, validateManifestData } from "../../../src/domain/manifest.ts"
import { planProfile } from "../../../src/domain/plan.ts"
import { fixture } from "./fixture.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")
const hprof = (...args: Array<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const servers = {
  docs: { command: "node", args: ["/opt/docs-server.mjs", "--flag with space"], env: { DOCS_TOKEN: "${DOCS_TOKEN}" } },
  search: { url: "http://127.0.0.1:9/mcp" },
  unused: { command: "node", args: ["/opt/unused.mjs"] }
}
const v2 = (mutate: (data: any) => void = () => {}) => {
  const f = fixture()
  f.data.version = 2
  f.data.mcp = { servers: structuredClone(servers), base: ["docs"] }
  f.data.profiles.dev.mcp = { add: ["search"], exclude: [] }
  mutate(f.data)
  f.save()
  return f
}
const code = (data: unknown) => {
  const r = validateManifestData(data)
  return Result.isFailure(r) ? r.failure.code : "OK"
}

describe("manifest v2 MCP fragments", () => {
  test("v1 manifests may not use v2 fields; v2 without mcp is valid", () => {
    const f = fixture()
    expect(code(f.data)).toBe("OK")
    expect(code({ ...f.data, mcp: { servers: {}, base: [] } })).toBe("MANIFEST_INVALID")
    const profileOnly = structuredClone(f.data)
    profileOnly.profiles.dev.mcp = { add: [], exclude: [] }
    expect(code(profileOnly)).toBe("MANIFEST_INVALID")
    expect(Result.isFailure(validateManifestData(profileOnly)) && validateManifestData(profileOnly)).toMatchObject({ failure: { message: expect.stringContaining("requires manifest version 2") } })
    expect(code({ ...f.data, version: 2 })).toBe("OK")
  })

  test("MCP cross-field rules fail at load with their own codes and no values", () => {
    const secret = "sk-test-0000000000000000"
    expect(code(v2((d) => { d.mcp.servers.search.headers = { Authorization: `Bearer ${secret}` } }).data)).toBe("MCP_SECRET_LITERAL")
    // A secret in an UNSELECTED definition is refused too: the manifest never holds one.
    expect(code(v2((d) => { d.mcp.servers.unused.env = { KEY: secret } }).data)).toBe("MCP_SECRET_LITERAL")
    expect(code(v2((d) => { d.profiles.dev.mcp.exclude = ["typo"] }).data)).toBe("MCP_UNKNOWN_SERVER")
    expect(code(v2((d) => { d.mcp.base = ["nope"] }).data)).toBe("MCP_UNKNOWN_SERVER")
    expect(code(v2((d) => { d.mcp.servers["my-srv"] = { url: "http://127.0.0.1:9/a" }; d.mcp.servers["my_srv"] = { url: "http://127.0.0.1:9/b" } }).data)).toBe("MCP_NAME_COLLISION")
    const f = v2((d) => { d.mcp.servers.search.headers = { Authorization: `Bearer ${secret}` } })
    const r = hprof("plan", f.file, "dev", "--json")
    expect(r.status).toBe(1)
    expect(r.stdout).toBe("")
    expect(JSON.parse(r.stderr).error.code).toBe("MCP_SECRET_LITERAL")
    expect(r.stderr).not.toContain(secret)
  })

  test("plan shows only the explicitly selected servers as literal native config; nothing starts", async () => {
    const f = v2()
    const marker = path.join(f.root, "spawned")
    const manifest = await Effect.runPromise(loadManifest(f.file).pipe(Effect.provide(BunServices.layer)))
    const plan = await Effect.runPromise(planProfile(manifest, "dev", "pi", "strict").pipe(Effect.provide(BunServices.layer)))
    expect(plan.mcp!.selected).toEqual(["docs", "search"])
    expect(Object.keys(plan.mcp!.servers)).toEqual(["docs", "search"])
    expect(plan.mcp!.servers.docs).toEqual(servers.docs)
    expect(plan.mcp!.requiredEnv).toEqual(["DOCS_TOKEN"])
    expect(JSON.stringify(plan)).not.toContain("unused")
    expect(fs.existsSync(marker)).toBe(false)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    // Excluding a base server removes it; the plan id changes with the selection.
    const excluded = v2((d) => { d.profiles.dev.mcp.exclude = ["docs"] })
    const p2 = JSON.parse(hprof("plan", excluded.file, "dev", "--json").stdout)
    expect(p2.mcp.selected).toEqual(["search"])
    // Claude (Phase 7) renders the same selection as a strict --mcp-config document.
    const claude = v2((d) => { d.targets.claude = { executable: "claude", env: [] } })
    const p3 = JSON.parse(hprof("plan", claude.file, "dev", "claude", "degraded", "--json").stdout)
    expect(Object.keys(p3.mcp.servers)).toEqual(["docs", "search"])
    expect(p3.mcp.policy).toMatch(/--strict-mcp-config/)
    expect(JSON.stringify(p3)).not.toContain("unused")
    // Adapters without MCP materialization say so plainly.
    const hermes = v2((d) => { d.targets.hermes = { executable: "hermes", env: [] } })
    const p4 = JSON.parse(hprof("plan", hermes.file, "dev", "hermes", "describe", "--json").stdout)
    expect(p4.mcp.servers).toEqual({})
    expect(p4.mcp.policy).toMatch(/NOT configured/)
  })

  test("v1 plans carry no mcp field (parity with the accepted plan id)", async () => {
    const f = fixture()
    const plan = JSON.parse(hprof("plan", f.file, "dev", "--json").stdout)
    expect("mcp" in plan).toBe(false)
  })
})
