/** `hprof drafts` (shared read-only draft queue) and `hprof report` (effective sources and counts). */
import { Console, Effect } from "effect"
import { Argument, Command } from "effect/cli"
import { AgentIds, Identifier, loadManifest } from "../domain/manifest.ts"
import { Modes } from "../domain/plan.ts"
import { authoringAdvice, draftQueue } from "../reporting/drafts.ts"
import { effectiveReport } from "../reporting/effective.ts"
import { renderFailures } from "./output.ts"
import { jsonFlag } from "./plan.ts"

const manifestArg = Argument.String("manifest").pipe(Argument.withDescription("Path to the profiles manifest (JSON)"))

export const draftsCommand = Command.make("drafts", { manifest: manifestArg, json: jsonFlag }, ({ json, manifest }) =>
  Effect.gen(function*() {
    const loaded = yield* loadManifest(manifest)
    const queue = yield* draftQueue(loaded)
    const advice = Object.keys(loaded.data.profiles).sort().flatMap((id) => {
      const text = authoringAdvice(loaded, id)
      return text ? [{ profile: id, advisory: text }] : []
    })
    yield* Console.log(json ? JSON.stringify({ ...queue, authoring: advice }, null, 2) : [
      `${queue.total} draft(s) awaiting review (read-only; nothing granted)`,
      ...queue.groups.flatMap((g) => [
        `${g.source} (${g.origin}, owner ${g.owner}) ${g.draftRoot}${g.authoringFor.length ? ` — authoring destination for ${g.authoringFor.join(", ")}` : ""}`,
        ...g.drafts.map((d) => `  ${(d.name ?? d.relative).padEnd(24)} ${d.git.padEnd(12)} ${d.valid ? "" : `invalid (${d.problem}) `}${d.approvedSameName.length ? "same name as an approved skill" : ""}`)
      ]),
      ...advice.map((a) => `authoring (${a.profile}): ${a.advisory}`)
    ].join("\n"))
  }).pipe(renderFailures(json ? "json" : "human"))).pipe(Command.withDescription("List drafts in every declared draft root, grouped by source and authoring profile (read-only)"))

export const reportCommand = Command.make("report", {
  manifest: manifestArg,
  profile: Argument.String("profile").pipe(Argument.withSchema(Identifier), Argument.withDescription("Profile identifier")),
  agent: Argument.Literals("agent", AgentIds).pipe(Argument.withDefault("pi"), Argument.withDescription(`Target harness (default pi)`)),
  mode: Argument.Literals("mode", Modes).pipe(Argument.withDefault("strict"), Argument.withDescription("Selection mode (default strict)")),
  json: jsonFlag
}, ({ agent, json, manifest, mode, profile }) =>
  Effect.gen(function*() {
    const report = yield* effectiveReport(yield* loadManifest(manifest), profile, agent, mode)
    const c = report.counts
    yield* Console.log(json ? JSON.stringify(report, null, 2) : [
      `profile ${report.profile} · agent ${report.agent} · plan ${report.planId}`,
      `counts: selected ${c.selected}, expected listed ${c.expectedListed}, loadable by name ${c.byNameLoadable}, observed ${c.observed}`,
      `shadowing: ${report.nativeShadowing}`,
      ...report.skills.map((s) => `  ${s.id.padEnd(20)} ${s.visibility.padEnd(13)} ${s.change.padEnd(32)} ${s.canonicalPath}${s.candidates.length > 1 ? ` (+${s.candidates.length - 1} same-name candidate(s))` : ""}${s.sameNameDrafts.length ? " (same-name draft)" : ""}`),
      `change scope: ${report.changeScope}`
    ].join("\n"))
  }).pipe(renderFailures(json ? "json" : "human"))).pipe(Command.withDescription("Report effective canonical sources, shadowing, counts and SKILL.md changes for a profile (read-only)"))
