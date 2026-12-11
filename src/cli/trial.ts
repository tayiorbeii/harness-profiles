/**
 * `hprof trial <manifest> <profile> <source> <draft-path> -- [Pi argv...]`
 *
 * One Pi session (`--no-session` forced) with the profile's skills plus one
 * draft bundle; nothing is promoted or granted beyond that session. Native
 * stdio and status pass through as with `run`; a cleanup that had to preserve
 * unexpected state is reported on stderr.
 */
import { Console, Effect, Stdio } from "effect"
import { Argument, Command } from "effect/cli"
import { trialProfile, CLEANED } from "../adoption/trial.ts"
import { Identifier, loadManifest } from "../domain/manifest.ts"
import { ViewHost } from "../views/host.ts"
import { CliExit, ExitCode, renderFailures, usageLine } from "./output.ts"
import { exitWith, nativeTail } from "./run.ts"

const USAGE = "trial requires <manifest> <profile> <source> <draft-path> -- [Pi argv...]"

export const trialCommand = Command.make(
  "trial",
  {
    manifest: Argument.String("manifest").pipe(Argument.withDescription("Path to the profiles manifest (JSON)")),
    profile: Argument.String("profile").pipe(Argument.withSchema(Identifier), Argument.withDescription("Profile identifier")),
    source: Argument.String("source").pipe(Argument.withSchema(Identifier), Argument.withDescription("Source whose declared draftRoot holds the draft")),
    draft: Argument.String("draft-path").pipe(Argument.withDescription("Draft bundle path relative to that draftRoot")),
    native: Argument.String("native").pipe(Argument.variadic(), Argument.withDescription("Pi arguments after `--`, forwarded verbatim"))
  },
  ({ draft, manifest, native, profile, source }) =>
    Effect.gen(function*() {
      const forwarded = nativeTail(yield* (yield* Stdio.Stdio).args, native)
      if (forwarded === undefined) {
        yield* Console.error(usageLine(USAGE))
        return yield* new CliExit({ exitCode: ExitCode.usage })
      }
      const outcome = yield* Effect.flatMap(loadManifest(manifest), (loaded) => trialProfile(loaded, profile, source, draft, forwarded)).pipe(
        renderFailures("human")
      )
      if (outcome.cleanup !== CLEANED) yield* Console.error(`hprof: ${outcome.cleanup}`)
      yield* exitWith(outcome)
    })
).pipe(
  Command.withDescription("Run one Pi session with a draft skill added; cleans only owned resources and promotes nothing"),
  Command.provide(ViewHost.layer)
)
