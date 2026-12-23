/**
 * T3 Code adapter commands (specification §2):
 *
 *   hprof t3-pi PROFILE VARIANT -- PI_ARGV...
 *   hprof t3-pi-prepare --variant pi|claude-bridge|all [--profile ID] --json
 *   hprof t3-pi-prepare --variant ... [--profile ID] --apply --expect PREVIEW_ID --json
 *   hprof t3-pi-prepare --variant ... [--profile ID] --review FILE --json   (preview only)
 *
 * `t3-pi` takes its arguments from the raw invocation (everything after the
 * subcommand, literal) and parses them with the dedicated adapter parser; the
 * ordinary launch allowlists are not involved.
 */
import { Console, Effect, Option, Stdio } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { Identifier, loadManifest } from "../domain/manifest.ts"
import { t3Pi } from "../integrations/t3/launch.ts"
import { prepareT3Native, t3ClaudeView, T3NativeAgents } from "../integrations/t3/native.ts"
import { applyPreparation, presentPreparation, previewPreparation, previewReview } from "../integrations/t3/prepare.ts"
import { T3ReviewError } from "../integrations/t3/worksheet.ts"
import { warnSkipped } from "../reporting/skipped.ts"
import { ViewHost } from "../views/host.ts"
import { applyView, recoverView } from "../views/transactions.ts"
import { approved, fail } from "../workspace/files.ts"
import { CliExit, ExitCode, renderError, renderFailures } from "./output.ts"
import { exitWith } from "./run.ts"
import { selfInvocation } from "./selfInvocation.ts"
import { approvalFlags, show } from "./workspace.ts"

/** Arguments after the `t3-pi` subcommand token, skipping leading global `--bindings V` pairs. */
export const t3Tail = (raw: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
  let index = 0
  while (raw[index] === "--bindings" && raw[index + 1] !== undefined) index += 2
  return raw[index] === "t3-pi" ? raw.slice(index + 1) : undefined
}

const renderable = (error: unknown) =>
  typeof error === "object" && error !== null && typeof (error as any).code === "string" && typeof (error as any).message === "string"
    ? error as { _tag: string; code: string; message: string }
    : { _tag: "T3Error", code: "T3_ACCESS", message: "registration or Pi package metadata could not be read" }

export const t3PiCommand = Command.make("t3-pi", {
  argv: Argument.String("argv").pipe(Argument.variadic(), Argument.withDescription("PROFILE VARIANT -- PI_ARGV... (literal)"))
}, () => Effect.gen(function*() {
  const tail = t3Tail(yield* (yield* Stdio.Stdio).args) ?? []
  const outcome = yield* t3Pi(tail).pipe(Effect.catch((failure) =>
    Effect.andThen(
      Console.error(renderError(renderable(failure.error), "human")),
      Effect.fail(new CliExit({ exitCode: failure.usage ? ExitCode.usage : ExitCode.failure }))
    )))
  yield* Effect.sync(() => process.stdout.write(outcome.stdout))
  const native = outcome.native
  if (native === undefined || (native.code === 0 && native.signal === null)) return
  // The host wrote its own diagnostics; add one line on stderr, then pass its status through verbatim.
  yield* Console.error(renderError({
    _tag: "T3HostExit",
    code: "T3_HOST_EXIT",
    message: native.signal !== null ? `the Pi session host ended by ${native.signal}` : `the Pi session host exited with status ${native.code}`
  }, "human"))
  yield* exitWith(native)
})).pipe(
  Command.withDescription("T3 Code Pi-driver entry used by prepared profile facades; not for interactive use")
)

export const t3PiPrepareCommand = Command.make("t3-pi-prepare", {
  variant: Flag.Literals("variant", ["pi", "claude-bridge", "all"] as const).pipe(Flag.withDescription("Variant scope: pi, claude-bridge or all")),
  profile: Flag.String("profile").pipe(Flag.optional, Flag.withDescription("Canonical profile id or alias (default: every registered profile)")),
  review: Flag.String("review").pipe(Flag.optional, Flag.withDescription("Operator-transcribed T3 Settings UI rows and acknowledgments to review (preview only)")),
  ...approvalFlags
}, ({ variant, profile, review, apply, expect, json }) => Effect.gen(function*() {
  const options = { variant, self: selfInvocation(), ...(Option.isSome(profile) ? { profile: profile.value } : {}) }
  if (apply && Option.isSome(review)) return yield* new T3ReviewError({ code: "T3_REVIEW_INVALID", message: "--review is preview-only; apply never consults T3 observations" })
  if (Option.isSome(review)) yield* show(json, yield* previewReview(options, review.value))
  else if (apply) yield* show(json, yield* applyPreparation(options, Option.getOrUndefined(expect)))
  else yield* show(json, presentPreparation(yield* previewPreparation(options)))
}).pipe(
  Effect.mapError((e) => "code" in (e as object) ? e as { _tag: string; code: string; message: string } : renderable(e)),
  renderFailures(json ? "json" : "human")
)).pipe(
  Command.withDescription("Preview/apply hprof-owned T3 profile facades and a registration worksheet; never changes T3 settings")
)

export const t3NativeCommand = Command.make("t3-native", {
  manifest: Argument.String("manifest"),
  profile: Argument.String("profile").pipe(Argument.withSchema(Identifier)),
  agent: Argument.Literals("agent", T3NativeAgents),
  recover: Flag.Boolean("recover").pipe(Flag.withDefault(false), Flag.withDescription("Recover interrupted Claude plugin preparation")),
  ...approvalFlags
}, ({ manifest, profile, agent, apply, expect, recover, json }) => Effect.gen(function*() {
  if (agent === "codex" && (apply || recover)) return yield* fail("T3_NATIVE_READ_ONLY", "Codex launch arguments are rendered without applying files")
  if (apply && recover) return yield* fail("T3_NATIVE_MODE", "Choose either --apply or --recover")
  if (recover) {
    const target = yield* t3ClaudeView(yield* loadManifest(manifest), profile)
    return yield* show(json, yield* recoverView(target))
  }
  const replan = Effect.flatMap(loadManifest(manifest), (loaded) => prepareT3Native(loaded, profile, agent))
  const preparation = yield* replan
  yield* warnSkipped(preparation.skipped)
  if (!apply || preparation.view === undefined) return yield* show(json, { ...preparation.report, applied: false })
  yield* approved(preparation.view.id, Option.getOrUndefined(expect))
  const result = yield* applyView(preparation.view, Effect.map(replan, (next) => ({ id: next.view?.id ?? "" })))
  yield* show(json, { ...preparation.report, applied: true, unchanged: result.unchanged })
}).pipe(renderFailures(json ? "json" : "human"))).pipe(
  Command.withDescription("Compose profile grants as native launch arguments for an existing T3 Claude or Codex provider"),
  Command.provide(ViewHost.layer)
)
