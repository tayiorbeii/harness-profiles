// `hprof render ... orca` through the public CLI on a fixture Orca bot directory. No Orca install is
// available locally: link semantics are attributed prior observations; this tests hprof's read-only
// rendering, diff and refusals, not Orca itself.
import { afterAll, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { hprof, SECRETS, snapshot, world } from "../../fixtures/render/world.ts"

const worlds: Array<ReturnType<typeof world>> = []
const fresh = () => {
  const w = world()
  worlds.push(w)
  return w
}
afterAll(() => {
  for (const w of worlds) w.cleanup()
})
const json = (r: ReturnType<typeof hprof>) => {
  expect(r.stderr).toBe("")
  expect(r.status).toBe(0)
  return JSON.parse(r.stdout)
}
const code = (r: ReturnType<typeof hprof>) => {
  expect(r.status).toBe(1)
  expect(r.stdout).toBe("")
  return /error\[([A-Z_]+)\]/.exec(r.stderr)?.[1]
}

describe("hprof render orca", () => {
  test("claude runtime: desired links to canonical folders and a diff that never replaces real folders", () => {
    const w = fresh()
    const r = json(hprof("render", w.file, "dev", "orca", "--target", w.bot, "--bot-runtime", "claude", "--json"))
    expect(r.evidence).toMatch(/prior external observation.*not a local receipt/)
    expect(r.target).toEqual({ kind: "orca-bot", path: w.bot, botRuntime: "claude" })
    expect(r.fragment.links).toEqual(["alpha", "beta", "delta", "epsilon"].map((n) => ({ link: path.join(w.bot, ".claude/skills", n), target: path.join(w.skills, n) })))
    expect(r.export.kind).toBe("independent")
    expect(r.diff).toEqual({
      create: ["epsilon"],
      correct: ["alpha"],
      retarget: [{ name: "beta", current: path.join(w.store, "s1") }],
      blocked: [{ name: "delta", kind: "real-folder", finding: "a real-folder already occupies .claude/skills/delta; hprof never replaces or copies it" }],
      ungranted: [{ name: "zeta", kind: "link" }],
      changed: true
    })
    // The bot's scanned skills/: real folders load regardless of grants; links there are ignored (prior).
    expect(r.scannedSkills).toEqual({ realFolders: ["beta"], ignoredLinks: ["linked-in-scanner"], shadows: ["beta"] })
    expect(r.strictness.strict).toBe(false)
    expect(r.omitted.filesNotRead).toEqual(["SOUL.md", ".env"])
    expect(r.omitted.persona).toMatch(/not read and never linked/)
    for (const secret of SECRETS) expect(JSON.stringify(r)).not.toContain(secret)
  })

  test("omp runtime uses .agents/skills; hermes runtime renders nothing and reports the unknown profile binding", () => {
    const w = fresh()
    const omp = json(hprof("render", w.file, "dev", "orca", "--target", w.bot, "--bot-runtime", "omp", "--json"))
    expect(omp.fragment.links[0].link).toBe(path.join(w.bot, ".agents/skills/alpha"))
    expect(omp.diff.create).toEqual(["alpha", "beta", "delta", "epsilon"])
    const hermes = json(hprof("render", w.file, "dev", "orca", "--target", w.bot, "--bot-runtime", "hermes", "--json"))
    expect(hermes.fragment).toBeNull()
    expect(hermes.diff).toBeNull()
    expect(hermes.unknown[0]).toMatch(/does not invent a bot-to-profile binding/)
  })

  test("read-only and deterministic: bot (links included), sources and state unchanged", () => {
    const w = fresh()
    const before = { bot: snapshot(w.bot), skills: snapshot(w.skills) }
    const a = hprof("render", w.file, "dev", "orca", "--target", w.bot, "--bot-runtime", "claude", "--diff")
    const b = hprof("render", w.file, "dev", "orca", "--target", w.bot, "--bot-runtime", "claude", "--diff")
    expect(a.status).toBe(0)
    expect(b.stdout).toBe(a.stdout)
    expect(a.stdout).toContain("  ! delta: a real-folder already occupies")
    for (const secret of SECRETS) expect(a.stdout + a.stderr).not.toContain(secret)
    expect({ bot: snapshot(w.bot), skills: snapshot(w.skills) }).toEqual(before)
    expect(fs.existsSync(w.state)).toBe(false)
  })

  test("refusals: unknown runtime is never guessed; unrecognized target; strict", () => {
    const w = fresh()
    expect(code(hprof("render", w.file, "dev", "orca", "--target", w.bot))).toBe("RENDER_RUNTIME_UNKNOWN")
    fs.mkdirSync(path.join(w.root, "not-a-bot"))
    expect(code(hprof("render", w.file, "dev", "orca", "--target", path.join(w.root, "not-a-bot"), "--bot-runtime", "claude"))).toBe("RENDER_TARGET_UNRECOGNIZED")
    expect(code(hprof("render", w.file, "dev", "orca", "strict", "--target", w.bot, "--bot-runtime", "claude"))).toBe("RENDER_STRICT_UNSUPPORTED")
  })
})
