/**
 * Drift between a native argument inventory and the installed harness's own
 * help. Pure: `scripts/check-native-args.ts` runs the binaries and the tests
 * feed captured fixtures (test/fixtures/native-help/).
 *
 * The parser reads only option-list and command-list sections of the three
 * help formats hprof launches (Pi's custom help, commander for Claude, clap for
 * Codex). A section starts at an unindented `Header:` line and ends at the next
 * unindented line, so Examples, Environment Variables and wrapped descriptions
 * are never read as options.
 */
import type { HelpSource, NativeArgInventory } from "./types.ts"

export interface HelpOptions {
  /** Option names as the native parser matches them: long names and short aliases. */
  readonly options: ReadonlyArray<string>
  /** Subcommand names and their aliases (`plugin|plugins`, `[aliases: e]`). */
  readonly subcommands: ReadonlyArray<string>
}

export interface DriftReport {
  /** In installed help, not in the inventory. */
  readonly added: ReadonlyArray<string>
  /** Non-hidden inventory option names no installed help lists. */
  readonly removed: ReadonlyArray<string>
  /** Subcommands in installed help the inventory doesn't classify. */
  readonly unclassifiedSubcommands: ReadonlyArray<string>
  /** Installed version differs from the version the inventory was taken from. */
  readonly versionChanged: { readonly inventory: string | null; readonly installed: string | null } | null
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g

export const stripAnsi = (text: string): string => text.replace(ANSI, "")

/** `1.4.0`, `2.1.340 (Claude Code)`, `codex-cli 0.171.0` → the dotted version. */
export const parseVersion = (raw: string): string | null => /\b(\d+\.\d+\.\d+(?:[-+][\w.]+)?)\b/.exec(stripAnsi(raw))?.[1] ?? null

/** Fixture file for a help source: positional words then `help`, e.g. `help.txt`, `exec-help.txt`. */
export const helpFixtureName = (source: HelpSource): string =>
  [...source.args.filter((arg) => !arg.startsWith("-")), "help"].join("-") + ".txt"

/** Help sources whose subcommand list is the harness's top level (no subcommand word in the invocation). */
export const isTopLevel = (source: HelpSource): boolean => source.args.every((arg) => arg.startsWith("-"))

const OPTION_NAME = /^(-{1,2}[A-Za-z0-9?][\w-]*)/
const SUBCOMMAND_NAME = /^[a-z][\w-]*$/i
const HEADER = /^([A-Za-z][\w -]*):(.*)$/
/** Option entries start at indent 2 (Pi, commander, clap shorts) or 6 (clap long-only); wrapped text sits deeper. */
const MAX_OPTION_INDENT = 6
const MAX_COMMAND_INDENT = 4

const indentOf = (line: string) => line.length - line.trimStart().length

type Section = "options" | "commands" | "usage" | "other"

const sectionOf = (header: string): Section => {
  const h = header.trim().toLowerCase()
  if (h === "usage") return "usage"
  if (h === "commands" || h === "subcommands") return "commands"
  // `Options:`, `Global options:`, Pi's `Extension CLI Flags:` (cut by stopAt).
  if (/(^|\s)(options|flags)$/.test(h)) return "options"
  return "other"
}

/** Names on one option entry line: the part before the description column, split on commas. */
const optionNames = (entry: string): Array<string> => {
  const head = entry.trim().split(/\s{2,}/)[0]!
  const names: Array<string> = []
  for (const part of head.split(",")) {
    const match = OPTION_NAME.exec(part.trim())
    if (match) names.push(match[1]!)
  }
  return names
}

/**
 * Option and subcommand names in one help text. Text from the first line containing `stopAt`
 * on is ignored (Pi appends loaded extensions' flags after its own).
 */
export const helpOptions = (text: string, stopAt?: string): HelpOptions => {
  let lines = stripAnsi(text).replace(/\r\n?/g, "\n").split("\n")
  if (stopAt !== undefined) {
    const stop = lines.findIndex((line) => line.includes(stopAt))
    if (stop !== -1) lines = lines.slice(0, stop)
  }
  const options = new Set<string>()
  const commandEntries: Array<{ head: string; text: string }> = []
  let program: string | undefined
  let section: Section = "other"

  for (const line of lines) {
    if (line.trim() === "") continue
    const indent = indentOf(line)
    if (indent === 0) {
      const header = HEADER.exec(line)
      section = header ? sectionOf(header[1]!) : "other"
      // `Usage: claude [options]` on the header line, or on the next line (Pi).
      if (section === "usage" && header![2]!.trim() !== "") program ??= header![2]!.trim().split(/\s+/)[0]
      continue
    }
    const trimmed = line.trim()
    switch (section) {
      case "usage":
        program ??= trimmed.split(/\s+/)[0]
        break
      case "options":
        if (indent <= MAX_OPTION_INDENT && trimmed.startsWith("-")) for (const name of optionNames(trimmed)) options.add(name)
        break
      case "commands":
        if (indent <= MAX_COMMAND_INDENT) commandEntries.push({ head: trimmed, text: trimmed })
        else if (commandEntries.length > 0) commandEntries[commandEntries.length - 1]!.text += ` ${trimmed}`
        break
      case "other":
        break
    }
  }

  const subcommands = new Set<string>()
  for (const entry of commandEntries) {
    const words = entry.head.split(/\s+/)
    // Pi writes `pi install <source>`: drop the program name.
    const word = words[0] === program && words.length > 1 ? words[1]! : words[0]!
    for (const name of word.split("|")) if (SUBCOMMAND_NAME.test(name)) subcommands.add(name)
    const aliases = /\[aliases?: ([^\]]+)\]/.exec(entry.text)
    if (aliases) for (const alias of aliases[1]!.split(",")) if (SUBCOMMAND_NAME.test(alias.trim())) subcommands.add(alias.trim())
  }
  return { options: [...options], subcommands: [...subcommands] }
}

/**
 * Compare an inventory with the installed help. `helpTexts[i]` is the output of `inventory.help[i]`.
 * Options are collected from every help source (the validator matches options globally);
 * subcommands only from top-level sources (the validator classifies the first positional only).
 */
export const driftReport = (
  inventory: NativeArgInventory,
  helpTexts: ReadonlyArray<string>,
  installedVersion: string | null
): DriftReport => {
  const helpOptionNames = new Set<string>()
  const helpSubcommands = new Set<string>()
  inventory.help.forEach((source, i) => {
    const parsed = helpOptions(helpTexts[i] ?? "", source.stopAt)
    for (const name of parsed.options) helpOptionNames.add(name)
    if (isTopLevel(source)) for (const name of parsed.subcommands) helpSubcommands.add(name)
  })
  const known = new Set(inventory.options.flatMap((option) => option.names))
  const classified = new Set(inventory.subcommands.flatMap((sub) => sub.names))
  const visible = inventory.options.filter((option) => option.hidden !== true).flatMap((option) => option.names)
  const installed = installedVersion === null ? null : parseVersion(installedVersion) ?? installedVersion
  return {
    added: [...helpOptionNames].filter((name) => !known.has(name)).sort(),
    removed: visible.filter((name) => !helpOptionNames.has(name)).sort(),
    unclassifiedSubcommands: [...helpSubcommands].filter((name) => !classified.has(name)).sort(),
    versionChanged: installed === inventory.version ? null : { inventory: inventory.version, installed }
  }
}

export const hasDrift = (report: DriftReport): boolean =>
  report.added.length > 0 || report.removed.length > 0 || report.unclassifiedSubcommands.length > 0 || report.versionChanged !== null
