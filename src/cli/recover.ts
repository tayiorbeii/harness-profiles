/** `hprof recover <manifest> <profile> [agent] [--json]` — finish/undo an interrupted transaction. */
import { Effect } from "effect"
import { Command } from "effect/cli"
import { ViewHost } from "../views/host.ts"
import { recoverView } from "../views/transactions.ts"
import { report, viewArgs, viewTarget } from "./apply.ts"
import { renderFailures } from "./output.ts"

export const recoverCommand = Command.make("recover", viewArgs, ({ agent, json, manifest, profile }) =>
  Effect.gen(function*() {
    const result = yield* recoverView(yield* viewTarget(manifest, profile, agent))
    yield* report(
      json,
      result,
      result.recovered ? `recovered interrupted transaction (committed: ${result.committed})` : "nothing to recover; owned entries verified"
    )
  }).pipe(renderFailures(json ? "json" : "human"))).pipe(
    Command.withDescription("Recover from an interrupted apply/remove/rollback; takes over only a dead same-host writer's lock"),
    Command.provide(ViewHost.layer)
  )
