/**
 * Native argument inventory types: one record per harness, built from the
 * installed binary's own help. Every option is pass, merge or refuse; a launch
 * validates forwarded arguments against it (`check.ts`), and the drift check
 * (`scripts/check-native-args.ts`) fails when installed help lists an option
 * the inventory doesn't.
 */
import type { AgentId } from "../../domain/manifest.ts"

/**
 * How many tokens an option takes, as the native parser sees it.
 * - none: boolean.
 * - one: exactly one value (next token, or attached `--opt=v` where the syntax allows).
 * - optional: the next token, unless it looks like an option (or `@file` for Pi).
 * - variadic: every following token up to the next option-looking token.
 */
export type Arity = "none" | "one" | "optional" | "variadic"

/**
 * - pass: doesn't touch the profile boundary; forwarded unchanged.
 * - merge: overlaps something hprof sets and has a defined combined meaning;
 *   forwarded (or rewritten by the harness's merge rule) and reported as a
 *   launch-time extension of the profile.
 * - refuse: undoes the boundary or redirects hprof's private native root.
 */
export type ArgClass = "pass" | "merge" | "refuse"

/** Per-value verdict for options whose class depends on the value (Pi `-e`, Codex `-c`). */
export type ValueVerdict =
  | { readonly class: "pass" }
  | { readonly class: "merge"; readonly reason: string; readonly rule?: string }
  | { readonly class: "refuse"; readonly reason: string }

export interface OptionSpec {
  /** Canonical name first, then aliases, exactly as the native parser matches them. */
  readonly names: ReadonlyArray<string>
  readonly arity: Arity
  readonly class: ArgClass
  /** One line. Required for merge and refuse; for refuse it says what to do instead. */
  readonly reason: string
  /** Merge rule id applied at invocation (`merge.ts`); absent = the native parser accumulates it. */
  readonly rule?: string
  /** Not in `--help`; evidenced elsewhere (docs, parser source). The drift check doesn't expect it in help. */
  readonly hidden?: true
  /** Value-dependent class; overrides `class` for that occurrence. */
  readonly value?: (value: string) => ValueVerdict
}

export interface SubcommandSpec {
  readonly names: ReadonlyArray<string>
  readonly class: "pass" | "refuse"
  readonly reason: string
  /** The subcommand's first positional starts a command line run as-is (Codex `sandbox <cmd>...`); its flags aren't the harness's. */
  readonly commandAfter?: true
}

export interface NativeSyntax {
  /** `--opt=value`: "all" options accept it; "unknown-only" (Pi) only for extension flags. */
  readonly inlineValue: "all" | "unknown-only"
  /**
   * Options the inventory doesn't list (an upgraded harness may add them):
   * - pass: forwarded, and reported at launch as unchecked. They are treated as taking no
   *   separate value, so the token after one is still checked as an option or subcommand.
   * - defer: Pi's rule for extension flags (the next token is its value unless it starts with
   *   `-` or `@`); Pi validates them after extensions load.
   * - refuse: allowlist-only inventories (OMP, no captured help).
   */
  readonly unknownLong: "refuse" | "defer" | "pass"
  /** Where a subcommand is recognised: only argv[0] (Pi) or the first positional (commander, clap). */
  readonly subcommandAt: "first-arg" | "first-positional"
  /** Short options can be bundled (`-pv`) or take an attached value (`-mgpt`). */
  readonly shortBundling: boolean
}

export interface HelpSource {
  /** Arguments to the harness executable, e.g. ["--help"] or ["exec", "--help"]. */
  readonly args: ReadonlyArray<string>
  /** Help text after this line is not the harness's own (Pi lists loaded extensions' flags). */
  readonly stopAt?: string
}

export interface NativeArgInventory {
  readonly agent: AgentId
  /** Version the inventory was taken from (`<executable> --version`), or null when never captured. */
  readonly version: string | null
  readonly help: ReadonlyArray<HelpSource>
  readonly syntax: NativeSyntax
  readonly options: ReadonlyArray<OptionSpec>
  readonly subcommands: ReadonlyArray<SubcommandSpec>
  /**
   * Allowlist-only inventories (no captured help, e.g. OMP): unknown options are refused and the
   * drift check reports "not captured" rather than pass.
   */
  readonly captured: boolean
}
