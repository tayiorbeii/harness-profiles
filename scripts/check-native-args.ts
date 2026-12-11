// Drift check for native argument inventories (src/launch/native-args/).
//
// For each registered inventory, runs the installed harness's `--version` and
// the help invocations the inventory lists, and fails when the help lists an
// option or subcommand the inventory doesn't classify, an inventory option has
// left the help, or the version moved. Run it after every harness upgrade.
//
// Only `--version` and `--help` invocations run, with stdin closed, a timeout
// and a neutral environment (PI_OFFLINE=1): no session starts and no model
// request is sent.
//
//   bun run check:native-args                    check every installed harness
//   bun run check:native-args -- --write-fixtures   also refresh test/fixtures/native-help/
//
// Executables: HPROF_<AGENT>_BIN, else `<agent>` on PATH.
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { driftReport, hasDrift, helpFixtureName, parseVersion, stripAnsi } from "../src/launch/native-args/drift.ts"
import { INVENTORIES } from "../src/launch/native-args/inventories.ts"
import type { NativeArgInventory } from "../src/launch/native-args/types.ts"

const TIMEOUT_MS = 20_000
const FIXTURES = path.join(import.meta.dir, "..", "test", "fixtures", "native-help")
const writeFixtures = process.argv.includes("--write-fixtures")

const neutralEnv = (): Record<string, string> => {
  const env: Record<string, string> = { PI_OFFLINE: "1", NO_COLOR: "1", TERM: "dumb", DISABLE_AUTOUPDATER: "1" }
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG", "USER"]) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

const run = (executable: string, args: ReadonlyArray<string>): { ok: true; text: string } | { ok: false; error: string } => {
  const result = Bun.spawnSync({
    cmd: [executable, ...args],
    cwd: tmpdir(),
    env: neutralEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: TIMEOUT_MS
  })
  const stdout = stripAnsi(result.stdout.toString())
  if (result.exitedDueToTimeout) return { ok: false, error: `\`${args.join(" ")}\` timed out after ${TIMEOUT_MS / 1000}s` }
  if (!result.success) return { ok: false, error: `\`${args.join(" ")}\` exited ${result.exitCode ?? result.signalCode}` }
  // Help goes to stdout; stderr carries unrelated warnings (Pi model-pattern notices).
  return { ok: true, text: stdout.trim() === "" ? stripAnsi(result.stderr.toString()) : stdout }
}

const binVar = (agent: string) => `HPROF_${agent.toUpperCase().replace(/-/g, "_")}_BIN`

const resolve = (agent: string): string | null => {
  const explicit = process.env[binVar(agent)]
  if (explicit !== undefined && explicit !== "") return explicit
  return Bun.which(agent)
}

const list = (label: string, names: ReadonlyArray<string>) => (names.length > 0 ? [`  ${label}: ${names.join(", ")}`] : [])

/** One harness: printed lines and whether it fails the check. */
const check = (inventory: NativeArgInventory): { lines: Array<string>; failed: boolean } => {
  const agent = inventory.agent
  if (!inventory.captured) {
    return { lines: [`${agent}: skipped: not captured (allowlist-only inventory, no help to compare; unknown options are refused)`], failed: false }
  }
  const executable = resolve(agent)
  if (executable === null) {
    return { lines: [`${agent}: skipped: not installed (no \`${agent}\` on PATH; set ${binVar(agent)})`], failed: false }
  }
  const version = run(executable, ["--version"])
  if (!version.ok) return { lines: [`${agent}: ERROR ${version.error} (${executable})`], failed: true }
  const texts: Array<string> = []
  for (const source of inventory.help) {
    const help = run(executable, source.args)
    if (!help.ok) return { lines: [`${agent}: ERROR ${help.error} (${executable})`], failed: true }
    texts.push(help.text)
  }
  const installed = parseVersion(version.text)
  if (writeFixtures) {
    const dir = path.join(FIXTURES, agent)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, "version.txt"), version.text.trim() + "\n")
    inventory.help.forEach((source, i) => writeFileSync(path.join(dir, helpFixtureName(source)), texts[i]!))
  }
  const report = driftReport(inventory, texts, version.text)
  if (!hasDrift(report)) return { lines: [`${agent} ${installed}: ok`], failed: false }
  return {
    lines: [
      `${agent}: DRIFT (inventory ${inventory.version ?? "none"}, installed ${installed ?? "unreadable"})`,
      ...(report.versionChanged ? [`  version changed: ${report.versionChanged.inventory ?? "none"} -> ${report.versionChanged.installed ?? "unreadable"}`] : []),
      ...list("added (in help, not in inventory)", report.added),
      ...list("removed (in inventory, not in help)", report.removed),
      ...list("unclassified subcommands", report.unclassifiedSubcommands)
    ],
    failed: true
  }
}

let failed = false
for (const inventory of Object.values(INVENTORIES)) {
  if (inventory === undefined) continue
  const result = check(inventory)
  for (const line of result.lines) console.log(line)
  failed ||= result.failed
}
if (writeFixtures) console.log(`fixtures written to ${path.relative(process.cwd(), FIXTURES)}`)
if (failed) {
  console.log("native-args: drift found; update the inventory in src/launch/native-args/<agent>.ts (see docs/adapters.md, Forwarded arguments)")
  process.exit(1)
}
