/**
 * Ordinary launches report whether the installed version is outside the
 * tested set. Hooks are passed on every version; adapters can require qualification for other features. Version-dependent behaviour picks the newest qualified
 * behaviour for unknown and newer versions (`atLeast`).
 */

/** tested: in the tested set; untested: read but not tested; unknown: `--version` could not be read. */
export type VersionStatus = "tested" | "untested" | "unknown"

export const versionStatus = (version: string | null, tested: ReadonlyArray<string>): VersionStatus =>
  version === null ? "unknown" : tested.includes(version) ? "tested" : "untested"

const parts = (version: string): ReadonlyArray<number> => version.split(".").map((p) => Number.parseInt(p, 10) || 0)

/** True when `version` is `minimum` or newer (numeric x.y.z comparison). */
export const atLeast = (version: string, minimum: string): boolean => {
  const a = parts(version)
  const b = parts(minimum)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return true
}

/**
 * One line for the plan's limitations and the launch's stderr, or null for a tested version.
 * `name` is the harness's product name, e.g. "Claude Code".
 */
export const untestedVersionNote = (
  name: string, version: string | null, tested: ReadonlyArray<string>,
  policy = "hprof launches it anyway and its curation is unverified on this version."
): string | null => {
  const status = versionStatus(version, tested)
  if (status === "tested") return null
  const which = status === "unknown" ? `${name} version could not be read (<executable> --version)` : `${name} ${version} is not a tested version`
  return `${which} (tested: ${tested.join(", ")}); ${policy}`
}

/** Oldest version of each harness on which hprof's hook delivery was run. */
const HOOKS_TESTED_FROM = {
  claude: ["Claude Code", "2.1.333"], codex: ["Codex", "0.171.0"], pi: ["Pi", "1.4.0"], omp: ["OMP", "19.4.1"]
} as const

/**
 * Hooks are never refused by version. An older harness can ignore them without an error,
 * so an older or unreadable version gets this line; null otherwise.
 */
export const hookVersionNote = (agent: keyof typeof HOOKS_TESTED_FROM, version: string | null): string | null => {
  const [name, since] = HOOKS_TESTED_FROM[agent]
  if (version !== null && atLeast(version, since)) return null
  return `${version === null ? `${name} version could not be read` : `${name} ${version} is older than ${since}`}; hprof passes the selected hooks anyway, but ${name} may ignore them. Check that they run.`
}
