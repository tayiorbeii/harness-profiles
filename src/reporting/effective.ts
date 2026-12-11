/**
 * Effective-source and count report for one profile/agent (E23; Phase 14).
 * Read-only: resolves the plan's selection, lists every approved candidate
 * and draft with the same native name, states known native shadowing per
 * adapter route, classifies listing/by-name visibility from frontmatter where
 * the adapter's semantics are evidenced (Pi; OMP and Claude v2 routes),
 * and compares SKILL.md fingerprints against the currently applied owned
 * generation receipt (no new ledger). Observed counts come only from native
 * observation; this command never starts a native process, so they are
 * reported unknown. Character or skill counts are never presented as tokens.
 */
import { Effect, FileSystem, Option, Result, Schema } from "effect"
import * as path from "node:path"
import { fromPlatformError } from "../domain/errors.ts"
import type { AgentId, Manifest } from "../domain/manifest.ts"
import { decodeUtf8 } from "../domain/paths.ts"
import { planProfile, type Mode, type Plan } from "../domain/plan.ts"
import { frontmatterDocument, inventory } from "../domain/skills.ts"
import { Receipt } from "../views/metadata.ts"
import { draftQueue } from "./drafts.ts"

export type Visibility = "listed" | "by-name-only" | "unknown"
export type ChangeState = "unchanged-since-applied" | "skill-md-changed-since-applied" | "not-in-applied-generation" | "no-applied-generation"

export interface SkillReport {
  readonly id: string
  readonly name: string
  readonly canonicalPath: string
  readonly source: string
  readonly origin: string
  readonly updateOwner: string
  readonly bindingOrigin: string
  readonly candidates: ReadonlyArray<{ readonly path: string; readonly source: string; readonly selected: boolean }>
  readonly sameNameDrafts: ReadonlyArray<string>
  readonly visibility: Visibility
  readonly change: ChangeState
}

export interface EffectiveReport {
  readonly profile: string
  readonly agent: AgentId
  readonly planId: string
  readonly nativeShadowing: string
  readonly counts: {
    readonly selected: number
    readonly expectedListed: number | "unknown"
    readonly byNameLoadable: number | "unknown"
    readonly observed: "unknown (not observed: this command starts no native process)"
  }
  readonly changeScope: string
  readonly appliedGeneration: string | null
  readonly skills: ReadonlyArray<SkillReport>
}

/** Pure: what native discovery can add or shadow for this plan's route. */
export const nativeShadowing = (plan: Plan): string => {
  if (plan.agent === "pi") {
    return plan.nativeContext.status === "resolved" && plan.nativeContext.route === "base-agent-dir"
      ? "Pi on the base agent dir with --no-skills and explicit --skill paths: base/project skill discovery disabled; selected canonical paths are the only skills (EXPERIMENTAL route)."
      : "Pi with discovery disabled (--no-skills / SDK host noSkills) and explicit canonical skill paths: base, project and ~/.agents skills cannot shadow or add to the selection."
  }
  const v2 = plan.nativeContext.status === "resolved"
  if (plan.agent === "omp" && v2) {
    return "omp: native exact-name filter (--skills) over the ordinary context plus a per-invocation custom directory holding only the granted canonical bundles; custom-directory skills outrank same-name provider skills (the native copy becomes <ns>/<name>, outside the filter), and launch-time qualification (omp skill list) refuses a grant that would not load or would resolve to a non-canonical copy (observed 19.4.1). Expected-listed counts assume OMP's read tool is active (the prompt listing omits hidden skills, and all skills without a skill reader)."
  }
  if (plan.agent === "claude") {
    return v2
      ? "claude: degraded selection; user/project skills, agents and commands are suppressed by --setting-sources '' (observed on 2.1.74/2.1.178/2.1.333); selected skills load as plugin skills named hprof-<profile>:<name>, so they cannot collide with bare-name skills, but built-in skills and bundled plugins remain alongside them and their interplay is unknown."
      : "claude (v1): degraded selection; ambient/built-in/plugin skills may remain visible and native precedence against the selected references is unknown."
  }
  if (plan.agent === "codex") {
    return v2
      ? "codex: selected canonical developer_instructions references are the default skill context; automatic skill catalogs, bundled skills and project instruction injection are disabled. Native discovery/explicit $skill invocations and trusted project MCP configuration remain available; no exact native discovery allowlist or tool revocation is claimed."
      : "codex (v1): degraded selection; HOME/repo/system/bundled skills may load alongside the selected references."
  }
  return `${plan.agent}: launch unsupported by this build; native discovery and precedence unknown.`
}

/**
 * Evidence per adapter (frontmatter keys only):
 * - pi: `disable-model-invocation` skills are not listed to the model.
 * - omp v2 (19.4.1): `hide` or `disable-model-invocation` skills are omitted from the model's
 *   listing (system-prompt.ts:1072) but still offered as commands and resolvable by name (observed).
 * - claude v2 (2.1.74/2.1.178/2.1.333): plugin skills with `disable-model-invocation` appear in the
 *   init skills/slash commands but not in the model request; others appear in both (observed).
 * - codex and v1 claude: selected skills are reference text, not native skills: unknown.
 */
type VisibilityRoute = "pi" | "omp" | "claude-plugin" | "unknown"
const visibilityRoute = (plan: Plan): VisibilityRoute =>
  plan.agent === "pi"
    ? "pi"
    : plan.nativeContext.status !== "resolved"
    ? "unknown"
    : plan.agent === "omp"
    ? "omp"
    : plan.agent === "claude"
    ? "claude-plugin"
    : "unknown"

const visibilityOf = (front: Readonly<Record<string, unknown>> | null, route: VisibilityRoute): Visibility => {
  if (route === "unknown" || front === null) return "unknown"
  const hidden = front["disable-model-invocation"] === true || (route === "omp" && front.hide === true)
  return hidden ? "by-name-only" : "listed"
}

const decodeReceipt = Schema.decodeUnknownOption(Receipt)

/** The applied generation's recorded {id → fingerprint}, if a view exists for this profile/agent. */
const appliedFingerprints = Effect.fnUntraced(function*(plan: Plan) {
  const fs = yield* FileSystem.FileSystem
  const file = path.join(path.dirname(plan.privateRoot), "receipt.json")
  const text = yield* fs.readFileString(file).pipe(Effect.option)
  if (Option.isNone(text)) return null
  let json: unknown
  try { json = JSON.parse(text.value) } catch { return null }
  const receipt = decodeReceipt(json)
  if (Option.isNone(receipt) || receipt.value.current === null) return null
  const generation = receipt.value.generations.find((g) => g.id === receipt.value.current)
  if (!generation) return null
  const fingerprints = new Map<string, string>()
  for (const skill of generation.selected) {
    const record = skill as { id?: unknown; fingerprint?: unknown }
    if (typeof record.id === "string" && typeof record.fingerprint === "string") fingerprints.set(record.id, record.fingerprint)
  }
  return { id: generation.id, fingerprints }
})

export const effectiveReport = Effect.fnUntraced(function*(manifest: Manifest, profile: string, agent: AgentId, mode: Mode) {
  const fs = yield* FileSystem.FileSystem
  const plan = yield* planProfile(manifest, profile, agent, mode)
  const approved = yield* inventory(manifest)
  const drafts = yield* draftQueue(manifest)
  const applied = yield* appliedFingerprints(plan)
  const route = visibilityRoute(plan)
  const skills: Array<SkillReport> = []
  for (const skill of plan.selected) {
    const body = decodeUtf8(yield* fs.readFile(path.join(skill.path, "SKILL.md")).pipe(Effect.mapError(fromPlatformError)))
    const front = frontmatterDocument(body)
    const binding = manifest.data.bindings[skill.id]
    skills.push({
      id: skill.id,
      name: skill.name,
      canonicalPath: skill.path,
      source: skill.source,
      origin: skill.origin,
      updateOwner: skill.owner,
      bindingOrigin: binding ? `explicit binding ${binding.source}/${binding.path}` : "unique native name in approved inventory",
      candidates: approved.filter((c) => c.name === skill.name).map((c) => ({ path: c.path, source: c.source, selected: c.path === skill.path })),
      sameNameDrafts: drafts.groups.flatMap((group) => group.drafts.filter((d) => d.name === skill.name).map((d) => d.path)),
      visibility: visibilityOf(Result.isSuccess(front) ? front.success : null, route),
      change: applied === null
        ? "no-applied-generation"
        : !applied.fingerprints.has(skill.id)
        ? "not-in-applied-generation"
        : applied.fingerprints.get(skill.id) === skill.fingerprint
        ? "unchanged-since-applied"
        : "skill-md-changed-since-applied"
    })
  }
  const known = route !== "unknown" && skills.every((s) => s.visibility !== "unknown")
  return {
    profile,
    agent,
    planId: plan.id,
    nativeShadowing: nativeShadowing(plan),
    counts: {
      selected: skills.length,
      expectedListed: known ? skills.filter((s) => s.visibility === "listed").length : "unknown",
      byNameLoadable: route !== "unknown" ? skills.length : "unknown",
      observed: "unknown (not observed: this command starts no native process)"
    },
    changeScope: "SKILL.md bytes of each selected bundle versus the currently applied owned generation receipt; supporting files, upstream history and installer versions are not tracked (baseline unknown when no generation is applied).",
    appliedGeneration: applied?.id ?? null,
    skills
  } satisfies EffectiveReport
})
