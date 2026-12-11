/**
 * Nonsecret Claude Bridge context identity and changed-context refusal
 * (D07). A Bridge-owned native session is stamped with the context it was
 * created in; a later resume, fork or reload re-resolves the current context
 * and compares. First release: any difference, or a missing/foreign stamp,
 * refuses with a new-session instruction. No speculative cache rebuild.
 *
 * Identity components, each digested separately and then together:
 * - profile: canonical profile id and variant;
 * - skills: resolved selected membership (id, native name) with each skill's
 *   content fingerprint from the ordinary resolver (sha256 of SKILL.md text
 *   as read, not mtime); sorted, so order alone never changes identity;
 * - module: qualified Bridge package name, version and binding version;
 * - policy: the fixed managed policy literal.
 * Machine-local paths, config contents, tokens and environment values are not
 * inputs and never appear in a stamp.
 *
 * Wiring is not done here: the owner of session metadata stores the stamp and
 * calls `checkBridgeContext` before any transcript is opened or activated.
 * A synthetic check of this function is not acceptance A29 on the host path.
 */
import { Result, Schema } from "effect"
import { digest } from "../../domain/paths.ts"
import type { SelectedSkill } from "../../domain/skills.ts"
import type { BridgeModuleIdentity } from "./bridge.ts"
import type { T3Variant } from "./roles.ts"

export const BRIDGE_CONTEXT_KIND = "hprof-t3-bridge-context"

export interface BridgeContextInput {
  readonly profile: string
  readonly variant: T3Variant
  readonly skills: ReadonlyArray<Pick<SelectedSkill, "id" | "name" | "fingerprint">>
  readonly module: BridgeModuleIdentity
  readonly policy: "hprof-t3-v1"
}

const Hex = Schema.String.check(Schema.makeFilter((value: string) => /^[0-9a-f]{64}$/.test(value) || "expected sha256 hex"))
const COMPONENTS = ["profile", "skills", "module", "policy"] as const
export type BridgeContextComponent = typeof COMPONENTS[number]

export const BridgeContextStamp = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal(BRIDGE_CONTEXT_KIND),
  profile: Schema.String,
  variant: Schema.Literals(["pi", "claude-bridge"]),
  components: Schema.Struct({ profile: Hex, skills: Hex, module: Hex, policy: Hex }),
  identity: Hex
})
export type BridgeContextStamp = typeof BridgeContextStamp.Type

const identityOf = (components: BridgeContextStamp["components"]) =>
  digest({ version: 1, kind: BRIDGE_CONTEXT_KIND, components: COMPONENTS.map((name) => [name, components[name]]) })

/** Deterministic nonsecret stamp for one resolved context. */
export const bridgeContextStamp = (input: BridgeContextInput): BridgeContextStamp => {
  const skills = input.skills
    .map((skill) => [skill.id, skill.name, skill.fingerprint] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  const components = {
    profile: digest({ profile: input.profile, variant: input.variant }),
    skills: digest(skills),
    module: digest([input.module.packageName, input.module.version, input.module.bindingVersion]),
    policy: digest(input.policy)
  }
  return { version: 1, kind: BRIDGE_CONTEXT_KIND, profile: input.profile, variant: input.variant, components, identity: identityOf(components) }
}

export type BridgeContextOperation = "resume" | "fork" | "reload"

export class BridgeContextRefused extends Schema.TaggedError<BridgeContextRefused>()("BridgeContextRefused", {
  code: Schema.Literals(["T3_BRIDGE_CONTEXT_ABSENT", "T3_BRIDGE_CONTEXT_UNOWNED", "T3_BRIDGE_CONTEXT_CHANGED"]),
  operation: Schema.Literals(["resume", "fork", "reload"]),
  changed: Schema.Array(Schema.Literals(COMPONENTS)),
  message: Schema.String
}) {}

const decodeStamp = Schema.decodeUnknownResult(BridgeContextStamp)

/**
 * Compare a session's stored stamp with the current one before transcript
 * activation. Same context: valid, nothing rebuilt. Absent, foreign or
 * internally inconsistent stamp, or any changed component: refused with an
 * explicit new-session instruction.
 */
export const checkBridgeContext = (
  stored: unknown,
  current: BridgeContextStamp,
  operation: BridgeContextOperation
): Result.Result<void, BridgeContextRefused> => {
  const target = `${current.profile}/${current.variant}`
  const instruction = `start a new ${target} session; this release does not ${operation} a Claude Bridge session across a context change and nothing was opened`
  const refuse = (code: BridgeContextRefused["code"], why: string, changed: ReadonlyArray<BridgeContextComponent> = []) =>
    Result.fail(new BridgeContextRefused({ code, operation, changed: [...changed], message: `${why}: ${instruction}` }))
  if (stored === undefined || stored === null) return refuse("T3_BRIDGE_CONTEXT_ABSENT", "the session has no hprof Claude Bridge context stamp")
  const decoded = decodeStamp(stored)
  if (Result.isFailure(decoded) || decoded.success.identity !== identityOf(decoded.success.components)) {
    return refuse("T3_BRIDGE_CONTEXT_UNOWNED", "the session's Claude Bridge context stamp is not one this integration wrote")
  }
  const previous = decoded.success
  const changed = COMPONENTS.filter((name) => previous.components[name] !== current.components[name])
  if (previous.profile !== current.profile || previous.variant !== current.variant) {
    if (!changed.includes("profile")) changed.unshift("profile")
  }
  if (changed.length > 0 || previous.identity !== current.identity) {
    return refuse("T3_BRIDGE_CONTEXT_CHANGED", `the Claude Bridge context changed (${changed.join(", ") || "identity"})`, changed)
  }
  return Result.void
}
