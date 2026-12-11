/** Bounded, read-only discovery. Default links may point outside their discovery root;
 * canonical identity is the resolved bundle, never a second physical copy. */
import { Effect, FileSystem } from "effect"
import * as os from "node:os"
import * as path from "node:path"
import { readSkill, frontmatterDocument } from "../domain/skills.ts"
import { decodeUtf8, digest } from "../domain/paths.ts"

export const defaultSkillRoots = (home = os.homedir(), cwd = process.cwd(), env: Readonly<Record<string, string | undefined>> = process.env) => [...new Set([
  path.join(home, ".claude/skills"), path.join(home, ".agents/skills"),
  path.join(home, ".codex/skills"), path.join(home, ".codex/skills/.system"), path.join(home, ".pi/agent/skills"),
  path.join(home, ".omp/agent/skills"), path.join(home, ".hermes/skills"),
  ...(process.platform === "win32" ? [] : ["/etc/codex/skills"]),
  ...["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "HERMES_HOME"].flatMap((key) =>
    env[key] && path.isAbsolute(env[key]) ? [path.join(env[key], "skills"), ...(key === "CODEX_HOME" ? [path.join(env[key], "skills/.system")] : [])] : []),
  ...[".claude/skills", ".agents/skills", ".codex/skills", ".pi/skills", ".omp/skills"].map((p) => path.join(cwd, p))
])]

export interface DiscoveredSkill {
  readonly name: string
  readonly description: string
  readonly path: string
  readonly fingerprint: string
  readonly references: ReadonlyArray<string>
}

export const discoverSkills = Effect.fnUntraced(function*(roots: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const found = new Map<string, DiscoveredSkill>()
  const directories: Array<{ path: string; status: string }> = []
  const issues: Array<{ path: string; code: string }> = []
  for (const root of [...new Set(roots.map((r) => path.resolve(r)))].sort()) {
    const scan = Effect.gen(function*() {
      if (!(yield* fs.exists(root))) { directories.push({ path: root, status: "not present" }); return }
      const references = (yield* fs.exists(path.join(root, "SKILL.md"))) ? [root]
        : (yield* fs.readDirectory(root)).filter((n) => !n.startsWith(".")).sort().map((n) => path.join(root, n))
      // One level only (or an explicitly supplied bundle): no whole-disk traversal or acquisition.
      for (const reference of references) {
        yield* Effect.gen(function*() {
          const canonical = yield* fs.realPath(reference)
          if ((yield* fs.stat(canonical)).type !== "Directory" || !(yield* fs.exists(path.join(canonical, "SKILL.md")))) return
          const skill = yield* readSkill(canonical)
          const front = yield* Effect.fromResult(frontmatterDocument(decodeUtf8(yield* fs.readFile(path.join(canonical, "SKILL.md")))))
          const existing = found.get(canonical)
          found.set(canonical, { ...skill, description: String(front.description), references: [...(existing?.references ?? []), reference] })
        }).pipe(Effect.catch((e) => Effect.sync(() => { issues.push({ path: reference, code: "code" in e ? String(e.code) : "DISCOVERY_UNREADABLE" }) })))
      }
      directories.push({ path: root, status: "scanned" })
    })
    yield* scan.pipe(Effect.catch(() => Effect.sync(() => { directories.push({ path: root, status: "unreadable" }) })))
  }
  const skills = [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
  const ambiguous = [...new Set(skills.map((s) => s.name))].filter((name) => skills.filter((s) => s.name === name).length > 1)
  return { directories, skills, ambiguous, issues, readOnly: true, inventoryId: digest({ directories, skills, issues }) }
})
