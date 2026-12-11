// Fails unless docs/implementation/effect-rewrite/baseline-map.md maps every
// accepted v0.1 test (all 45, by exact name) to new tests that exist.
//   bun scripts/check-baseline-map.ts
// The 45 reference-contract names are frozen below; no Git history is required.
import * as fs from "node:fs"
import * as path from "node:path"

const V01: ReadonlyArray<readonly [file: string, title: string]> = [
  ["adapters.test.js", "Claude/Codex explicit degraded root/config controls and reference-only skills"],
  ["adapters.test.js", "named harness descriptors are literal and protocol-aware, no native record edits"],
  ["adapters.test.js", "Windows launcher contract uses literal arrays and rejects cmd/bat shims rather than shell"],
  ["adoption.test.js", "one-session draft trial loads explicit draft reference and cleans without promotion"],
  ["adoption.test.js", "trial preserves unexpected native state rather than recursive deletion"],
  ["adoption.test.js", "explicit existing-profile inventory preserves relative link context and never opens secrets/settings"],
  ["exports.test.js", "ordinary context references deterministic compact launch export without changing defaults"],
  ["launch.test.js", "CLI forwards literal argv, cwd, env names, root, stdio and exit status without shell"],
  ["launch.test.js", "conflicting native flags and subcommands fail before apply; env values never appear in plan"],
  ["launch.test.js", "credential flag values and malformed manifest contents are not echoed in errors"],
  ["launch.test.js", "writer lock spans native lifetime; different profile roots can launch concurrently"],
  ["launch.test.js", "unhandled native termination remains a termination signal at wrapper boundary"],
  ["launch.test.js", "real child stdin/stdout and wrapper signal propagation"],
  ["manifest.test.js", "mixed origins, explicit selection, exclusions and new acquisitions through CLI"],
  ["manifest.test.js", "duplicate requires binding; identity survives owner/name change; collision fails"],
  ["manifest.test.js", "reject malformed/unsafe/missing/draft and foreign local paths before mutation"],
  ["manifest.test.js", "unused unsafe bindings, prefix discovery flags and duplicate skill names are invalid"],
  ["manifest.test.js", "draft boundaries cannot be bypassed by another source or reversed nesting"],
  ["manifest.test.js", "CLI entry runs when invoked through a directory link as npm bins/alias paths do"],
  ["manifest.test.js", "logically empty, typed or invalid description scalars fail public validation before writes"],
  ["manifest.test.js", "supported nonempty plain, quoted and block description strings resolve"],
  ["manifest.test.js", "complete YAML syntax is validated, including malformed optional fields"],
  ["manifest.test.js", "valid optional nested metadata, aliases, quoted keys and YAML scalars resolve"],
  ["manifest.test.js", "malformed SKILL and init no overwrite"],
  ["plan.test.js", "read-only plan has stable isolated roots and environment names, no secret values"],
  ["plan.test.js", "every adapter distinguishes strict, deliberate degraded and unsupported"],
  ["plan.test.js", "state/source overlap and reserved environment rebindings fail"],
  ["preferences.test.js", "two profiles plan and launch distinct declared Pi preferences without changing curation or ordinary settings"],
  ["preferences.test.js", "Pi preference fields/types are explicit; discovery/root/env/auth and other-agent preferences fail before writes"],
  ["preferences.test.js", "changing Pi preferences uses explicit remove/reapply and preserves native/unowned state"],
  ["views.test.js", "apply twice uses canonical links; remove twice preserves sources and native/user state"],
  ["views.test.js", "CLI removes owned dangling references even if a source was deleted"],
  ["views.test.js", "retargeted links, generated settings drift and unowned real dirs are refused"],
  ["views.test.js", "stale plan, symlink-parent escape, unowned native settings and lock conflicts"],
  ["views.test.js", "rollback changes only owned selection pointer, never upstream bytes or native sessions"],
  ["views.test.js", "crash after generation staging preserves old view and recovers only owned partial generation"],
  ["views.test.js", "generation skills-parent retargeting and unowned child are preserved"],
  ["views.test.js", "interrupted removal resumes from journal without touching native secrets"],
  ["views.test.js", "recovery refuses a retargeted generations parent before touching partial work"],
  ["views.test.js", "unowned generation collision is refused before claiming recovery ownership"],
  ["views.test.js", "stale recovery never deletes a replacement live writer lock"],
  ["views.test.js", "takeover gate excludes a second recovery and is released only after primary acquisition"],
  ["views.test.js", "ordinary writer winning primary acquisition is preserved; interrupted takeover gates fail closed"],
  ["views.test.js", "owner-aware removal tolerates already missing generated entries but never modified ones"],
  ["views.test.js", "link denial has no copied fallback; recover cleans only expected work"]
]

const root = path.resolve(import.meta.dir, "..")
const map = fs.readFileSync(path.join(root, "docs/implementation/effect-rewrite/baseline-map.md"), "utf8")
const problems: Array<string> = []

// 1. Titles defined in each test file.
const titlesIn = new Map<string, Set<string>>()
const titles = (file: string): Set<string> => {
  if (!titlesIn.has(file)) {
    const full = path.join(root, file)
    const text = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : ""
    const found = new Set<string>()
    for (const m of text.matchAll(/\btest(?:\.\w+(?:\([^)]*\))?)*\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)) found.add(m[2]!)
    titlesIn.set(file, found)
  }
  return titlesIn.get(file)!
}

// 2. Parse map rows.
const rows = [...map.matchAll(/^\| (\d+) \| ([\w.-]+\.test\.js) › `([^`]+)` \| (.+?) \|(.*)\|$/gm)]
const mapped = new Map<string, number>()
for (const [, number, file, title, cell] of rows) {
  const key = `${file} › ${title}`
  mapped.set(key, (mapped.get(key) ?? 0) + 1)
  const targets = [...cell!.matchAll(/`(test\/effect\/[^`]+\.test\.ts)` › `([^`]+)`/g)]
  if (targets.length === 0) problems.push(`row ${number}: no new test referenced`)
  for (const [, newFile, newTitle] of targets) {
    if (!fs.existsSync(path.join(root, newFile!))) problems.push(`row ${number}: missing file ${newFile}`)
    else if (!titles(newFile!).has(newTitle!)) problems.push(`row ${number}: no test titled "${newTitle}" in ${newFile}`)
  }
}
for (const [file, title] of V01) {
  const count = mapped.get(`${file} › ${title}`) ?? 0
  if (count !== 1) problems.push(`${file} › "${title}" mapped ${count} times`)
}
if (rows.length !== V01.length) problems.push(`map has ${rows.length} rows; expected ${V01.length}`)

if (problems.length) {
  console.error(`baseline map check failed:\n- ${problems.join("\n- ")}`)
  process.exit(1)
}
console.log(`baseline map ok: ${V01.length} v0.1 tests mapped to ${new Set(rows.flatMap((r) => [...r[4]!.matchAll(/› `([^`]+)`/g)].map((m) => m[1]))).size} new tests`)
