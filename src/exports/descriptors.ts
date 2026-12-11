/**
 * Ordinary-session exports: literal launch descriptors and the compact
 * instruction reference. Pure: callers supply the validated plan inputs and an
 * explicit `SelfInvocation` (how to re-run this exact hprof program); nothing
 * here guesses the interpreter of a library caller.
 */
import { Result } from "effect"
import * as path from "node:path"
import { ExportError } from "../domain/errors.ts"
import type { AgentId, Manifest } from "../domain/manifest.ts"
import { capabilities, ompV2Capability, type Mode } from "../domain/plan.ts"
import type { SelfInvocation } from "../cli/selfInvocation.ts"
import { authoringAdvice } from "../reporting/drafts.ts"

export interface CommandDescriptor {
  readonly executable: string
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly shell: false
}

/** `hprof run <manifest> <profile> <agent> <mode> -- <forwarded...>` as literal fields. */
export const commandDescriptor = (
  self: SelfInvocation,
  manifest: Manifest,
  profile: string,
  agent: AgentId,
  mode: Mode,
  forwarded: ReadonlyArray<string> = []
): CommandDescriptor => ({
  executable: self.executable,
  // Re-invoke with the same machine-local bindings explicitly: a harness will not have HPROF_BINDINGS.
  argv: [...self.args, ...(manifest.bindings ? ["--bindings", manifest.bindings.file] : []), "run", manifest.file, profile, agent, mode, "--", ...forwarded],
  cwd: path.resolve(manifest.data.profiles[profile]!.cwd),
  shell: false
})

export const Surfaces = ["orca", "herdr", "t3"] as const
export type Surface = typeof Surfaces[number]
export const Protocols = ["interactive", "rpc", "json"] as const
export type Protocol = typeof Protocols[number]

export interface HarnessDescriptor extends CommandDescriptor {
  readonly surface: Surface
  readonly protocol: Protocol
  readonly installation: string
  readonly constraints: ReadonlyArray<string>
}

export const harnessDescriptor = (
  self: SelfInvocation,
  manifest: Manifest,
  profile: string,
  agent: AgentId,
  mode: Mode,
  surface: Surface,
  protocol: Protocol = "interactive"
): Result.Result<HarnessDescriptor, ExportError> => {
  const capability = manifest.data.version === 2 && agent === "omp" ? ompV2Capability : capabilities[agent]
  if (!capability.launch || mode === "describe") {
    return Result.fail(new ExportError({ code: "EXPORT_UNSUPPORTED_ADAPTER", message: "unsupported adapter has no runnable harness descriptor; use plan describe" }))
  }
  if (protocol !== "interactive" && agent !== "pi") {
    return Result.fail(new ExportError({ code: "EXPORT_PROTOCOL_UNSUPPORTED", message: "only Pi protocol descriptors established; other native protocols unverified" }))
  }
  const forwarded = protocol === "interactive" ? [] : ["--mode", protocol, "--no-session"]
  return Result.succeed({
    surface,
    protocol,
    ...commandDescriptor(self, manifest, profile, agent, mode, forwarded),
    installation: "manual executable/argv fields only; no bot/persona/plugin records modified",
    constraints: [
      "Fresh launches only; harness-supplied resume/root/discovery flags are refused.",
      "Orca real skill bundles remain real bundles; do not replace personas or masquerade skills as personas.",
      "Herdr terminal executable/argv fields may use interactive mode; no shell string required.",
      "T3 Binary path/Launch arguments or compatible command fields only. Provider may own mode/session args; verify compatibility before using. Existing-session/resume behavior unsupported.",
      "Descriptor emitted locally, not live-tested with Orca/Herdr/T3 provider integration; this does not modify their records.",
      protocol === "interactive" ? "Inherit terminal stdio." : "Protocol stdout reserved for native records; hprof emits no launch JSON."
    ]
  })
}

/** Compact launch reference for ordinary sessions: no skill bodies, no delegation grant. */
export const instructions = (self: SelfInvocation, manifest: Manifest): string => {
  const rows = [
    "# Explicit Harness Profiles launches", "",
    "Ordinary sessions keep their existing native defaults. Only an explicitly spawned child uses curated profile configuration. Spawn only when requested by the operator and permitted by the current harness; this reference grants no delegation authority.",
    "", "These are fresh-session commands, not resume/hot reload. Skill selection is not tool revocation, OS isolation or independent account identity. Pi supports explicit selection; Claude/Codex and v2 OMP require deliberate degraded mode; Antigravity/Hermes and v1 OMP launches are unsupported.", "",
    "For assistant-driven creation/editing read `hprof assistant-skill`. After explicitly registering this manifest, launch by profile/alias and agent; --model accepts one literal value including slashes and never changes a saved default.", "",
    "Use literal executable/argv/cwd fields (no shell interpolation). Interactive children inherit stdio; Pi JSON/RPC must be chosen explicitly, and only that protocol may use child stdout. Native credentials are not copied; review the identity policy and environment-name policy in hprof plan.", "",
    ...(manifest.bindings
      ? [`Machine-local context: these commands depend on the local bindings file ${manifest.bindings.file} (host ${manifest.bindings.host}); paths below are resolved for that host only and the file must exist where they run.`, ""]
      : [])
  ]
  for (const [id, profile] of Object.entries(manifest.data.profiles).sort(([a], [b]) => a.localeCompare(b))) {
    rows.push(`## ${id}`, profile.purpose, ...(profile.aliases?.length ? [`Aliases: ${profile.aliases.join(", ")}`] : []), "")
    const advice = authoringAdvice(manifest, id)
    if (advice) rows.push(`Authoring (advisory): ${advice}`, "")
    for (const agent of (Object.keys(manifest.data.targets) as Array<AgentId>).sort()) {
      const capability = manifest.data.version === 2 && agent === "omp" ? ompV2Capability : capabilities[agent]
      if (profile.agents && !profile.agents[agent]) {
        rows.push(`${agent}: not enabled for this profile; propose an edit before launching.`, "")
        continue
      }
      if (!capability.launch) {
        rows.push(`${agent}: unsupported — use hprof plan describe for limitations.`, "")
        continue
      }
      const mode: Mode = profile.agents?.[agent] ?? (capability.selection === "strict" ? "strict" : "degraded")
      rows.push(`### ${agent} (${mode})`, "```json", JSON.stringify(commandDescriptor(self, manifest, id, agent, mode), null, 2), "```", "")
    }
  }
  rows.push("## Opt-in inclusion (never installed automatically)", "",
    "- Pi ordinary session: pass `--append-system-prompt /absolute/path/to/export.md` to your ordinary Pi command; do not replace its discovery/root flags.",
    "- Claude ordinary session: an operator may add an `@/absolute/path/to/export.md` reference in the applicable CLAUDE.md; review native scope/import behavior.",
    "- Codex/other ordinary sessions: explicitly ask the agent to read this file, or add a read instruction in the applicable native AGENTS.md. This is a reference, not a claim of native @import support.",
    "- Include at the actual session scope. A sibling repository instruction file is not inherited. Never overwrite existing native instructions with this export.", "")
  return rows.join("\n")
}
