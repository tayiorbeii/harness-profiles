import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { applyConfiguration, previewConfiguration } from "../workspace/configure.ts"
import { defaultSkillRoots, discoverSkills } from "../workspace/discovery.ts"
import { ViewHost } from "../views/host.ts"
import { applyCleanup, previewCleanup } from "../workspace/cleanup.ts"
import { renderFailures } from "./output.ts"
import { jsonFlag } from "./plan.ts"
import assistantSkill from "../../skills/hprof/SKILL.md" with { type: "text" }

export const assistantSkillCommand = Command.make("assistant-skill", {}, () => Console.log(assistantSkill)).pipe(
  Command.withDescription("Print the bundled hprof assistant skill; never installs it or changes default discovery")
)

export const show = (json: boolean, value: unknown) => Console.log(json ? JSON.stringify(value, null, 2) : JSON.stringify(value, null, 2))
export const approvalFlags = {
  apply: Flag.Boolean("apply").pipe(Flag.withDefault(false), Flag.withDescription("Apply only after reviewing a preview")),
  expect: Flag.String("expect").pipe(Flag.optional, Flag.withDescription("Exact reviewed preview id")),
  json: jsonFlag
}
export const discoverCommand = Command.make("discover", {
  roots: Flag.String("root").pipe(Flag.atLeast(0), Flag.withDescription("Additional skill directory (repeatable)")),
  only: Flag.Boolean("only-supplied").pipe(Flag.withDefault(false), Flag.withDescription("Scan supplied roots only (no default locations)")),
  json: jsonFlag
}, ({ roots, only, json }) => discoverSkills([...(only ? [] : defaultSkillRoots()), ...roots]).pipe(
  Effect.flatMap((report) => show(json, report)), renderFailures(json ? "json" : "human")
)).pipe(Command.withDescription("Discover existing skill bundles and canonical origins; never acquires, grants or changes skills"))

export const cleanupCommand = Command.make("cleanup", {
  manifest: Argument.String("manifest"), profile: Argument.String("profile"),
  roots: Flag.String("root").pipe(Flag.atLeast(0), Flag.withDescription("Additional default-discovery root (repeatable)")),
  only: Flag.Boolean("only-supplied").pipe(Flag.withDefault(false)),
  ...approvalFlags
}, ({ manifest, profile, roots, only, apply, expect, json }) => Effect.gen(function*() {
  const preview = yield* previewCleanup(manifest, profile, [...(only ? [] : defaultSkillRoots()), ...roots])
  yield* show(json, apply ? yield* applyCleanup(preview, Option.getOrUndefined(expect) ?? "") : preview)
}).pipe(renderFailures(json ? "json" : "human"))).pipe(Command.withDescription("Separately preview/remove default skill links; real directories get relocation proposals only"))

export const configureCommand = Command.make("configure", {
  manifest: Argument.String("manifest"),
  proposal: Flag.String("proposal").pipe(Flag.withDescription("Proposed complete manifest JSON; original is never edited during preview")),
  noRegister: Flag.Boolean("no-register").pipe(Flag.withDefault(false), Flag.withDescription("Do not register this configuration for short launches; existing defaults are always preserved")),
  ...approvalFlags
}, ({ manifest, proposal, noRegister, apply, expect, json }) => Effect.gen(function*() {
  const preview = yield* previewConfiguration(manifest, proposal, !noRegister)
  if (apply) yield* show(json, yield* applyConfiguration(preview, Option.getOrUndefined(expect) ?? ""))
  else {
    const { original, candidate, changes, ...report } = preview
    yield* show(json, { ...report, diff: changes.map((c) => ({ file: c.file, before: JSON.parse(c.before ?? "null"), after: JSON.parse(c.after) })) })
  }
}).pipe(renderFailures(json ? "json" : "human"))).pipe(
  Command.withDescription("Preview profile changes and first-time short-launch registration; approve with --apply --expect"),
  Command.provide(ViewHost.layer)
)
