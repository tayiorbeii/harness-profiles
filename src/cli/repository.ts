import { Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import * as os from "node:os"
import * as path from "node:path"
import { applyCheckpoint, applyRepository, previewCheckpoint, previewRepository } from "../workspace/repository.ts"
import { previewSetup, writeSetup } from "../workspace/setup.ts"
import { renderFailures } from "./output.ts"
import { approvalFlags, show } from "./workspace.ts"

export const repoInitCommand = Command.make("repo-init", {
  manifest: Argument.String("manifest"), directory: Argument.String("directory"), ...approvalFlags
}, ({ manifest, directory, apply, expect, json }) => Effect.gen(function*() {
  const preview = yield* previewRepository(manifest, directory)
  yield* show(json, apply ? yield* applyRepository(preview, Option.getOrUndefined(expect) ?? "") : preview)
}).pipe(renderFailures(json ? "json" : "human"))).pipe(Command.withDescription("Preview/export portable configuration into an existing or new local Git repository; never copies skills or publishes"))

export const repoCheckpointCommand = Command.make("repo-checkpoint", {
  directory: Argument.String("directory"),
  include: Flag.String("include").pipe(Flag.atLeast(0), Flag.withDescription("Explicit user-owned repository skill file to include (repeatable)")),
  message: Flag.String("message").pipe(Flag.optional), ...approvalFlags
}, ({ directory, include, message, apply, expect, json }) => Effect.gen(function*() {
  const preview = yield* previewCheckpoint(directory, include)
  yield* show(json, apply ? yield* applyCheckpoint(preview, Option.getOrUndefined(expect) ?? "", Option.getOrUndefined(message) ?? "") : preview)
}).pipe(renderFailures(json ? "json" : "human"))).pipe(Command.withDescription("Preview/commit only configuration and explicitly included owned skill files; requires an empty index, runs normal Git hooks, never pushes"))

export const setupCommand = Command.make("setup", {
  manifest: Argument.String("manifest"),
  roots: Flag.String("root").pipe(Flag.atLeast(0), Flag.withDescription("Additional skill discovery root (repeatable)")),
  only: Flag.Boolean("only-supplied").pipe(Flag.withDefault(false), Flag.withDescription("Use supplied roots and repository hints only")),
  sources: Flag.String("source").pipe(Flag.atLeast(0), Flag.withDescription("Explicit source-id=/canonical/directory mapping (repeatable)")),
  piPackage: Flag.String("pi-package").pipe(Flag.optional, Flag.withDescription("Existing Pi SDK package root (absolute)")),
  piNode: Flag.String("pi-node").pipe(Flag.optional, Flag.withDescription("Existing Node executable for the Pi SDK host (absolute)")),
  piProviders: Flag.String("pi-provider").pipe(Flag.atLeast(0), Flag.withDescription("Explicit [profile/]module-id=/installed/module mapping (repeatable)")),
  hooks: Flag.String("hook").pipe(Flag.atLeast(0), Flag.withDescription("Bind a declared hook-id=/absolute/installed/hook (repeatable)")),
  stateRoot: Flag.String("state-root").pipe(Flag.withDefault(path.join(os.homedir(), ".local/state/hprof"))),
  write: Flag.String("write").pipe(Flag.optional, Flag.withDescription("Create a NEW .local.json bindings file after approval")),
  ...approvalFlags
}, ({ manifest, roots, only, sources, piPackage, piNode, piProviders, hooks, stateRoot, write, apply, expect, json }) => Effect.gen(function*() {
  const preview = yield* previewSetup(manifest, { roots, includeDefaults: !only, sources, stateRoot, host: process.env.HPROF_HOST ?? os.hostname(),
    piPackage: Option.getOrUndefined(piPackage), piNode: Option.getOrUndefined(piNode), piProviders, hooks })
  yield* show(json, apply ? yield* writeSetup(preview, Option.getOrUndefined(expect) ?? "", Option.getOrUndefined(write) ?? "") : preview)
}).pipe(renderFailures(json ? "json" : "human"))).pipe(Command.withDescription("Discover/propose local bindings after cloning configuration; report missing skills/agents without acquiring or changing grants"))
