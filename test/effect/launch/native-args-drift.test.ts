// Drift between native argument inventories and installed help (scripts/check-native-args.ts),
// on help captured from the real binaries (test/fixtures/native-help/).
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import * as path from "node:path"
import { driftReport, hasDrift, helpFixtureName, helpOptions, parseVersion, stripAnsi } from "../../../src/launch/native-args/drift.ts"
import { INVENTORIES } from "../../../src/launch/native-args/inventories.ts"
import { piInventory } from "../../../src/launch/native-args/pi.ts"
import type { NativeArgInventory } from "../../../src/launch/native-args/types.ts"

const FIXTURES = path.join(import.meta.dir, "..", "..", "fixtures", "native-help")
const fixture = (agent: string, file: string) => readFileSync(path.join(FIXTURES, agent, file), "utf8")
const PI_STOP = piInventory.help[0]!.stopAt

describe("helpOptions", () => {
  test("Pi: long names and multi-letter short aliases from the Options section only", () => {
    const { options, subcommands } = helpOptions(fixture("pi", "help.txt"), PI_STOP)
    expect(options).toContain("--name")
    expect(options).toContain("-n")
    expect(options).toContain("-nbt")
    expect(options).toContain("--list-models")
    expect(options).not.toContain("--") // "End option parsing" is not an option
    // Commands are written `pi install <source>`: the program name is dropped; `pi <command> --help` is not a command.
    expect([...subcommands].sort()).toEqual(["auth", "config", "install", "list", "mcp", "remove", "uninstall", "update"])
  })

  test("Pi: flags after stopAt (loaded extensions) and in Examples / Environment Variables are ignored", () => {
    const text = [
      "\x1b[1mOptions:\x1b[22m",
      "  --print, -p                    Non-interactive mode",
      "",
      "Extensions can register additional flags (e.g., --plan from plan-mode extension).",
      "Extension CLI Flags:",
      "  --plan                         Plan mode",
      ""
    ].join("\n")
    expect(helpOptions(text, PI_STOP).options).toEqual(["--print", "-p"])
    expect(helpOptions(text).options).toContain("--plan")

    const sections = "Examples:\n  --continue \"x\"\n\nEnvironment Variables:\n  PI_OFFLINE   - offline\n  --not-an-option\n"
    expect(helpOptions(sections).options).toEqual([])
  })

  test("Claude (commander): short-first entries, alias pairs, long entries on their own line", () => {
    const { options, subcommands } = helpOptions(fixture("claude", "help.txt"))
    for (const name of ["-n", "--name", "--allowedTools", "--allowed-tools", "--exclude-dynamic-system-prompt-sections", "--cloud", "-w", "--worktree"]) {
      expect(options).toContain(name)
    }
    // Wrapped description text that starts with an option (`--system-prompt[-file],` under --bare) is not an entry.
    for (const name of options) expect(name).toMatch(/^-{1,2}[A-Za-z][\w-]*$/)
    expect(subcommands).toContain("plugin")
    expect(subcommands).toContain("plugins")
    expect(subcommands).toContain("kill")
    expect(subcommands).not.toContain("prompt") // Arguments section
  })

  test("Codex (clap): indented long-only entries, possible-value lists skipped, [aliases: …] read", () => {
    const { options, subcommands } = helpOptions(fixture("codex", "help.txt"))
    for (const name of ["-c", "--config", "-m", "--model", "--remote-auth-token-env", "-a", "--ask-for-approval", "-V"]) expect(options).toContain(name)
    for (const name of options) expect(name).toMatch(/^-{1,2}[A-Za-z][\w-]*$/)
    for (const name of ["exec", "e", "apply", "a", "help", "migrate-nfs-db"]) expect(subcommands).toContain(name)
    expect(helpOptions(fixture("codex", "exec-help.txt")).options).toContain("--output-last-message")
  })

  test("ANSI is stripped and versions are parsed from each harness's --version", () => {
    expect(stripAnsi("\x1b[1mpi\x1b[22m")).toBe("pi")
    expect(parseVersion(fixture("pi", "version.txt"))).toBe("1.4.0")
    expect(parseVersion(fixture("claude", "version.txt"))).toBe("2.1.340")
    expect(parseVersion(fixture("codex", "version.txt"))).toBe("0.171.0")
  })
})

describe("driftReport", () => {
  const piHelp = fixture("pi", "help.txt")

  test("an option added to the help is drift", () => {
    const upgraded = piHelp.replace("  --offline ", "  --brand-new <x>                New thing\n  --offline ")
    const report = driftReport(piInventory, [upgraded], "1.4.0")
    expect(report.added).toEqual(["--brand-new"])
    expect(hasDrift(report)).toBe(true)
  })

  test("a subcommand added to the help is unclassified drift", () => {
    const upgraded = piHelp.replace("  pi list ", "  pi share <id>                 Share a session\n  pi list ")
    expect(driftReport(piInventory, [upgraded], "1.4.0").unclassifiedSubcommands).toEqual(["share"])
  })

  test("hidden inventory options are not reported as removed; visible ones are", () => {
    const withHidden: NativeArgInventory = {
      ...piInventory,
      options: [...piInventory.options, { names: ["--secret"], arity: "none", class: "pass", reason: "parser only", hidden: true }]
    }
    expect(hasDrift(driftReport(withHidden, [piHelp], "1.4.0"))).toBe(false)
    const visible: NativeArgInventory = { ...piInventory, options: [...piInventory.options, { names: ["--secret"], arity: "none", class: "pass", reason: "x" }] }
    expect(driftReport(visible, [piHelp], "1.4.0").removed).toEqual(["--secret"])
  })

  test("a version change is drift even when the options are unchanged", () => {
    const report = driftReport(piInventory, [piHelp], "1.4.1")
    expect(report.added).toEqual([])
    expect(report.versionChanged).toEqual({ inventory: "1.4.0", installed: "1.4.1" })
    expect(driftReport(piInventory, [piHelp], "pi 1.4.0\n").versionChanged).toBeNull()
  })

  test("subcommands are compared from top-level help only", () => {
    const nested: NativeArgInventory = { ...piInventory, help: [...piInventory.help, { args: ["install", "--help"] }] }
    const report = driftReport(nested, [piHelp, "Commands:\n  frobnicate   nested only\n"], "1.4.0")
    expect(report.unclassifiedSubcommands).toEqual([])
  })
})

describe("registered inventories match their captured help", () => {
  const registered = Object.values(INVENTORIES).filter((inventory): inventory is NativeArgInventory => inventory !== undefined)
  const withFixtures = registered.filter((inventory) => inventory.captured && existsSync(path.join(FIXTURES, inventory.agent)))

  test("every captured inventory with fixtures is covered", () => {
    expect(withFixtures.map((inventory) => inventory.agent)).toContain("pi")
  })

  for (const inventory of withFixtures) {
    test(`${inventory.agent}: fixture help produces no drift`, () => {
      const texts = inventory.help.map((source) => {
        const file = path.join(FIXTURES, inventory.agent, helpFixtureName(source))
        if (!existsSync(file)) throw new Error(`missing ${path.relative(FIXTURES, file)}: run \`bun run check:native-args -- --write-fixtures\``)
        return readFileSync(file, "utf8")
      })
      const version = fixture(inventory.agent, "version.txt")
      expect(parseVersion(version)).toBe(inventory.version)
      expect(driftReport(inventory, texts, version)).toEqual({ added: [], removed: [], unclassifiedSubcommands: [], versionChanged: null })
    })
  }
})
