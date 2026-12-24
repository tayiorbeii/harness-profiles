/**
 * The hprof command tree and its run policy. To add a subcommand: build it
 * with `Command.make` in its own module (handler errors piped through
 * `renderFailures(format)`), then append it to `withSubcommands` below.
 */
import { Console, Effect, Layer } from "effect"
import { CliConfig, Command, GlobalFlag } from "effect/cli"
import pkg from "../../package.json" with { type: "json" }
import { BindingsSetting, withSelectedBindings } from "./bindings.ts"
import { finalizeExit, presenterLayer } from "./output.ts"
import { applyCommand } from "./apply.ts"
import { planCommand } from "./plan.ts"
import { draftsCommand, reportCommand } from "./report.ts"
import {
  guidanceCommand,
  harnessCommand,
  initCommand,
  inspectPiCommand,
  instructionsCommand,
  listCommand,
  migrateCommand,
  resolveCommand,
  validateCommand
} from "./readonly.ts"
import { recoverCommand } from "./recover.ts"
import { renderCommand } from "./render.ts"
import { removeCommand } from "./remove.ts"
import { rollbackCommand } from "./rollback.ts"
import { runCommand } from "./run.ts"
import { trialCommand } from "./trial.ts"
import { selfInvocation } from "./selfInvocation.ts"
import { assistantSkillCommand, cleanupCommand, configureCommand, discoverCommand } from "./workspace.ts"
import { defaultLaunchAgents, launchCommand, registerCommand } from "./named.ts"
import { repoCheckpointCommand, repoInitCommand, setupCommand } from "./repository.ts"
import { t3NativeCommand, t3PiCommand, t3PiPrepareCommand } from "./t3.ts"

export const version: string = pkg.version

/** Unlisted diagnostic: how this program re-invokes itself (no I/O). */
const selfInvocationCommand = Command.make("self-invocation", {}, () => Console.log(JSON.stringify(selfInvocation()))).pipe(
  Command.unlisted
)

export const hprof = Command.make("hprof").pipe(
  Command.withDescription("Curated native harness profiles. Shortcuts such as hprof pi launch the registered default profile."),
  Command.withSubcommands([
    withSelectedBindings(assistantSkillCommand),
    withSelectedBindings(repoInitCommand),
    withSelectedBindings(repoCheckpointCommand),
    withSelectedBindings(setupCommand),
    withSelectedBindings(cleanupCommand),
    withSelectedBindings(registerCommand),
    withSelectedBindings(launchCommand),
    withSelectedBindings(discoverCommand),
    withSelectedBindings(configureCommand),
    withSelectedBindings(initCommand),
    withSelectedBindings(validateCommand),
    withSelectedBindings(listCommand),
    withSelectedBindings(resolveCommand),
    withSelectedBindings(planCommand),
    withSelectedBindings(applyCommand),
    withSelectedBindings(removeCommand),
    withSelectedBindings(recoverCommand),
    withSelectedBindings(rollbackCommand),
    withSelectedBindings(runCommand),
    withSelectedBindings(trialCommand),
    withSelectedBindings(instructionsCommand),
    withSelectedBindings(harnessCommand),
    withSelectedBindings(inspectPiCommand),
    withSelectedBindings(guidanceCommand),
    withSelectedBindings(migrateCommand),
    withSelectedBindings(draftsCommand),
    withSelectedBindings(reportCommand),
    withSelectedBindings(renderCommand),
    withSelectedBindings(t3PiCommand),
    withSelectedBindings(t3PiPrepareCommand),
    withSelectedBindings(t3NativeCommand),
    withSelectedBindings(selfInvocationCommand)
  ]),
  Command.withGlobalFlags([BindingsSetting])
)

/** CLI configuration: only --help/-h and --version/-v as global flags; value-safe presenter. */
export const cliConfigLayer: Layer.Layer<never> = Layer.mergeAll(
  CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }),
  presenterLayer
)

/** Profile-first/default shortcuts; explicit subcommands win and colliding profiles can use `launch`. */
const commands = new Set(["assistant-skill", "register", "launch", "discover", "configure", "init", "validate", "list", "resolve", "plan", "apply", "remove", "recover", "rollback", "run", "trial", "instructions", "harness", "inspect-pi", "guidance", "migrate", "drafts", "report", "render", "self-invocation", "cleanup", "repo-init", "repo-checkpoint", "setup", "t3-pi", "t3-pi-prepare", "t3-native"])
export const namedArguments = (argv: ReadonlyArray<string>): ReadonlyArray<string> => {
  let index = 0
  while (argv[index] === "--bindings" && argv[index + 1]) index += 2
  const first = argv[index]
  const next = argv[index + 1]
  if (defaultLaunchAgents.some((agent) => agent === first) && (next === undefined || next.startsWith("-"))) {
    return [...argv.slice(0, index), "launch", "default", ...argv.slice(index)]
  }
  return first && !first.startsWith("-") && !commands.has(first)
    ? [...argv.slice(0, index), "launch", ...argv.slice(index)] : argv
}

/** Run the CLI over explicit arguments; fails only with a rendered CliExit. */
export const runCli = (argv: ReadonlyArray<string>) =>
  Command.runWith(hprof, { version })(namedArguments(argv)).pipe(finalizeExit, Effect.provide(cliConfigLayer))
