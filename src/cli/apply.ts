/** `hprof apply <manifest> <profile> [agent] [mode] [--json]` — materialize the owned view. */
import { Console, Effect } from "effect"
import { Argument, Command } from "effect/cli"
import { AgentIds, Identifier, loadManifest, type AgentId } from "../domain/manifest.ts"
import { Modes, planProfile, viewContext, type Mode } from "../domain/plan.ts"
import { ViewHost } from "../views/host.ts"
import { applyView } from "../views/transactions.ts"
import { renderFailures } from "./output.ts"
import { jsonFlag } from "./plan.ts"

/** Arguments shared by the owned-view commands. */
export const viewArgs = {
  manifest: Argument.String("manifest").pipe(Argument.withDescription("Path to the profiles manifest (JSON)")),
  profile: Argument.String("profile").pipe(Argument.withSchema(Identifier), Argument.withDescription("Profile identifier")),
  agent: Argument.Literals("agent", AgentIds).pipe(Argument.withDefault("pi"), Argument.withDescription(`Target harness: ${AgentIds.join("|")} (default pi)`)),
  json: jsonFlag
}

/** Owned-view target for remove/recover/rollback. */
export const viewTarget = (file: string, profile: string, agent: AgentId) =>
  Effect.flatMap(loadManifest(file), (manifest) => viewContext(manifest, profile, agent))

const planFor = (file: string, profile: string, agent: AgentId, mode: Mode) =>
  Effect.flatMap(loadManifest(file), (manifest) => planProfile(manifest, profile, agent, mode))

/** Print `result` as JSON or as the human line. */
export const report = (json: boolean, result: unknown, human: string) => Console.log(json ? JSON.stringify(result, null, 2) : human)

export const applyCommand = Command.make(
  "apply",
  {
    ...viewArgs,
    mode: Argument.Literals("mode", Modes).pipe(Argument.withDefault("strict"), Argument.withDescription(`Selection mode: ${Modes.join("|")} (default strict)`))
  },
  ({ agent, json, manifest, mode, profile }) =>
    Effect.gen(function*() {
      const replan = planFor(manifest, profile, agent, mode)
      const result = yield* applyView(yield* replan, replan)
      yield* report(json, result, result.unchanged ? `unchanged: plan ${result.planId} is current (${result.generation})` : `applied plan ${result.planId} -> ${result.generation}`)
    }).pipe(renderFailures(json ? "json" : "human"))
).pipe(
  Command.withDescription("Create the plan's owned generation (canonical skill links, generated settings) and select it"),
  Command.provide(ViewHost.layer)
)
