/** `hprof remove <manifest> <profile> [agent] [--json]` — delete owned entries only. */
import { Effect } from "effect"
import { Command } from "effect/cli"
import { ViewHost } from "../views/host.ts"
import { removeView } from "../views/transactions.ts"
import { report, viewArgs, viewTarget } from "./apply.ts"
import { renderFailures } from "./output.ts"

export const removeCommand = Command.make("remove", viewArgs, ({ agent, json, manifest, profile }) =>
  Effect.gen(function*() {
    const result = yield* removeView(yield* viewTarget(manifest, profile, agent))
    yield* report(json, result, "removed owned view entries; unowned native state preserved")
  }).pipe(renderFailures(json ? "json" : "human"))).pipe(
    Command.withDescription("Remove owned generations and generated native files; never sources, auth or sessions"),
    Command.provide(ViewHost.layer)
  )
