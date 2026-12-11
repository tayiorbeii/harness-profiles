/**
 * Reviewed manual-T3-UI worksheet semantics (specification §7, D08/D09).
 *
 * hprof never authenticates to T3, reads its settings or creates rows. An
 * operator reviews T3's Settings UI, transcribes the nonsecret owned fields of
 * the provider rows they see (id, driver, binaryPath, launchArgs, display
 * name) and the logical-key -> actual-T3-id acknowledgments recorded after
 * earlier reviewed creations. This pure reducer compares that review against
 * the preparation worksheet and decides, per canonical profile/variant key:
 *
 * - `no-op`     the acknowledged actual row is present with exact owned fields;
 * - `adopt`     exactly one unacknowledged row has the exact owned fields and the
 *               variant is qualified; binding it needs an explicit acknowledgment;
 * - `create`    the variant is qualified and nothing matches or collides: create
 *               it through T3's native Add provider UI, then acknowledge the id T3
 *               actually generated;
 * - `unapplied` not qualified and nothing present: never create (the native form
 *               creates enabled rows);
 * - `conflict`  edited, missing, ambiguous or colliding rows: stop and review;
 *               never upsert, suffix-duplicate or infer ownership from a label.
 *
 * Unacknowledged rows that are not the key's exact owned match are untouched.
 * Orphans and rollback are review-only lists of exact acknowledged ids. A
 * reviewed decision is not evidence that T3 created anything.
 */
import { Result, Schema } from "effect"
import { digest, isSingleLineText } from "../../domain/paths.ts"

export const T3ReviewCode = Schema.Literals(["T3_REVIEW_INVALID", "T3_ACK_REFUSED"])
export type T3ReviewCode = typeof T3ReviewCode.Type
export class T3ReviewError extends Schema.TaggedError<T3ReviewError>()("T3ReviewError", { code: T3ReviewCode, message: Schema.String }) {}
const refuse = (code: T3ReviewCode, message: string) => Result.fail(new T3ReviewError({ code, message }))

/** One worksheet row as the reducer sees it; `ready` is explicit runtime qualification. */
export interface ReviewRow {
  readonly logicalKey: string
  readonly displayName: string
  readonly suggestedSlug: string
  readonly driver: "pi"
  readonly binaryPath: string
  readonly launchArgs: ""
  readonly ready: boolean
}

const Text = Schema.String.check(Schema.makeFilter((value: string) => (isSingleLineText(value) && value.length <= 4096) || "expected single-line text"))
const InstanceId = Schema.String.check(Schema.makeFilter((value: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) || "expected a T3 provider instance id"))
const LogicalKey = Schema.String.check(Schema.makeFilter((value: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/(?:pi|claude-bridge)$/.test(value) || "expected PROFILE/VARIANT"))

/** A provider row as transcribed by the operator from T3's Settings UI: owned, nonsecret fields only. */
export const ObservedRow = Schema.Struct({ id: InstanceId, driver: Text, binaryPath: Schema.String, launchArgs: Schema.String, displayName: Schema.String })
export type ObservedRow = typeof ObservedRow.Type

/** Recorded only after a reviewed successful native creation or explicit adoption. */
export const Acknowledgment = Schema.Struct({
  logicalKey: LogicalKey,
  actualInstanceId: InstanceId,
  driver: Schema.Literal("pi"),
  binaryPath: Text,
  launchArgs: Schema.Literal(""),
  via: Schema.Literals(["created", "adopted"])
})
export type Acknowledgment = typeof Acknowledgment.Type

/** Operator-authored review document; unknown fields (environment, config, secrets) are refused. */
export const ReviewDocument = Schema.Struct({
  version: Schema.Literal(1),
  observed: Schema.Array(ObservedRow),
  acknowledgments: Schema.Array(Acknowledgment)
})
export type ReviewDocument = typeof ReviewDocument.Type

export const decodeReviewDocument = (value: unknown): Result.Result<ReviewDocument, T3ReviewError> => {
  const decoded = Schema.decodeUnknownResult(ReviewDocument)(value, { onExcessProperty: "error" })
  // Never echo transcribed values: name the shape only.
  return Result.isFailure(decoded)
    ? refuse("T3_REVIEW_INVALID", "review document must be {version: 1, observed: [{id, driver, binaryPath, launchArgs, displayName}], acknowledgments: [{logicalKey, actualInstanceId, driver: \"pi\", binaryPath, launchArgs: \"\", via}]} with no other fields")
    : Result.succeed(decoded.success)
}

export type ConflictReason =
  | "acknowledged-missing"
  | "acknowledged-fields-changed"
  | "edited"
  | "duplicate"
  | "ambiguous"
  | "path-collision"
  | "label-collision"
  | "acknowledged-by-other-key"
  | "unqualified-row-present"

export type Decision =
  | { readonly logicalKey: string; readonly action: "no-op"; readonly actualInstanceId: string }
  | { readonly logicalKey: string; readonly action: "adopt"; readonly candidateId: string; readonly binaryPath: string }
  | { readonly logicalKey: string; readonly action: "create"; readonly displayName: string; readonly driver: "pi"; readonly binaryPath: string; readonly launchArgs: "" }
  | { readonly logicalKey: string; readonly action: "unapplied"; readonly reason: "not-qualified" }
  | { readonly logicalKey: string; readonly action: "conflict"; readonly reasons: ReadonlyArray<ConflictReason>; readonly ids: ReadonlyArray<string> }

export interface ReviewInput {
  readonly rows: ReadonlyArray<ReviewRow>
  /** Every registered logical key (any scope); acknowledgments outside it are orphans. */
  readonly registered: ReadonlyArray<string>
  readonly observed: ReadonlyArray<ObservedRow>
  readonly acknowledgments: ReadonlyArray<Acknowledgment>
}

export interface Bound { readonly logicalKey: string; readonly actualInstanceId: string }

export interface Review {
  readonly reviewId: string
  readonly decisions: ReadonlyArray<Decision>
  readonly counts: { readonly noOp: number; readonly adopt: number; readonly create: number; readonly unapplied: number; readonly conflict: number }
  readonly acknowledgments: ReadonlyArray<Acknowledgment>
  readonly observedIds: ReadonlyArray<string>
  /** Observed ids this review neither binds nor acts on (historical, unrelated, default, out of scope). */
  readonly untouched: ReadonlyArray<string>
  /** Acknowledged keys whose profile/variant is no longer registered: review-only, never deleted. */
  readonly orphans: ReadonlyArray<Bound & { readonly observed: boolean }>
  /** Exact acknowledged in-scope rows an operator may separately disable/remove in native UI; transcripts are kept. */
  readonly rollback: ReadonlyArray<Bound>
}

const exact = (o: ObservedRow, binaryPath: string) => o.driver === "pi" && o.binaryPath === binaryPath && o.launchArgs === ""
const byKey = <T extends { readonly logicalKey: string }>(a: T, b: T) => a.logicalKey < b.logicalKey ? -1 : a.logicalKey > b.logicalKey ? 1 : 0
const duplicate = (values: ReadonlyArray<string>) => values.find((value, index) => values.indexOf(value) !== index)

/** Pure: decide every in-scope logical key from an operator-reviewed observation. */
export const review = (input: ReviewInput): Result.Result<Review, T3ReviewError> => {
  if (duplicate(input.observed.map((o) => o.id)) !== undefined) return refuse("T3_REVIEW_INVALID", "observed T3 rows repeat an instance id")
  if (duplicate(input.acknowledgments.map((a) => a.logicalKey)) !== undefined) return refuse("T3_REVIEW_INVALID", "acknowledgments repeat a logical key")
  if (duplicate(input.acknowledgments.map((a) => a.actualInstanceId)) !== undefined) return refuse("T3_REVIEW_INVALID", "acknowledgments bind one T3 instance id to several logical keys")
  if (duplicate(input.rows.map((r) => r.logicalKey)) !== undefined) return refuse("T3_REVIEW_INVALID", "worksheet repeats a logical key")

  const observed = new Map(input.observed.map((o) => [o.id, o]))
  const ackByKey = new Map(input.acknowledgments.map((a) => [a.logicalKey, a]))
  const ackById = new Map(input.acknowledgments.map((a) => [a.actualInstanceId, a]))
  const referenced = new Set<string>()

  const decisions: Array<Decision> = input.rows.map((row): Decision => {
    const { logicalKey, binaryPath } = row
    const conflict = (reasons: ReadonlyArray<ConflictReason>, ids: ReadonlyArray<string>): Decision => {
      ids.forEach((id) => referenced.add(id))
      return { logicalKey, action: "conflict", reasons: [...new Set(reasons)], ids: [...new Set(ids)].sort() }
    }
    const ack = ackByKey.get(logicalKey)
    if (ack) {
      const current = observed.get(ack.actualInstanceId)
      if (!current) return conflict(["acknowledged-missing"], [])
      referenced.add(current.id)
      if (ack.binaryPath !== binaryPath) return conflict(["acknowledged-fields-changed"], [current.id])
      if (!exact(current, binaryPath)) return conflict(["edited"], [current.id])
      const others = input.observed.filter((o) => o.id !== current.id && o.binaryPath === binaryPath).map((o) => o.id)
      if (others.length) return conflict(["duplicate"], [current.id, ...others])
      return { logicalKey, action: "no-op", actualInstanceId: current.id }
    }
    const reasons: Array<ConflictReason> = []
    const ids: Array<string> = []
    const free: Array<string> = []
    for (const o of input.observed) {
      const reason: ConflictReason | undefined = exact(o, binaryPath)
        ? ackById.has(o.id) ? "acknowledged-by-other-key" : undefined
        : o.binaryPath === binaryPath ? "path-collision"
        : o.displayName === row.displayName || o.id === row.suggestedSlug ? "label-collision"
        : undefined
      if (reason) { reasons.push(reason); ids.push(o.id) }
      else if (exact(o, binaryPath)) free.push(o.id)
    }
    if (free.length > 1) reasons.push("ambiguous")
    if (free.length === 1 && !row.ready) reasons.push("unqualified-row-present")
    if (reasons.length) return conflict(reasons, [...ids, ...free])
    if (free.length === 1) {
      referenced.add(free[0]!)
      return { logicalKey, action: "adopt", candidateId: free[0]!, binaryPath }
    }
    return row.ready
      ? { logicalKey, action: "create", displayName: row.displayName, driver: "pi", binaryPath, launchArgs: "" }
      : { logicalKey, action: "unapplied", reason: "not-qualified" }
  })

  const registered = new Set(input.registered)
  const orphans = input.acknowledgments.filter((a) => !registered.has(a.logicalKey)).sort(byKey)
    .map((a) => ({ logicalKey: a.logicalKey, actualInstanceId: a.actualInstanceId, observed: observed.has(a.actualInstanceId) }))
  orphans.forEach((o) => referenced.add(o.actualInstanceId))
  const count = (action: Decision["action"]) => decisions.filter((d) => d.action === action).length
  const acknowledgments = [...input.acknowledgments].sort(byKey)
  const observedIds = input.observed.map((o) => o.id).sort()
  return Result.succeed({
    reviewId: digest({ kind: "t3-worksheet-review", rows: input.rows, registered: [...registered].sort(), observed: [...input.observed].sort((a, b) => a.id < b.id ? -1 : 1), acknowledgments }),
    decisions,
    counts: { noOp: count("no-op"), adopt: count("adopt"), create: count("create"), unapplied: count("unapplied"), conflict: count("conflict") },
    acknowledgments,
    observedIds,
    untouched: observedIds.filter((id) => !referenced.has(id)),
    orphans,
    rollback: decisions.flatMap((d) => d.action === "no-op" ? [{ logicalKey: d.logicalKey, actualInstanceId: d.actualInstanceId }] : [])
  })
}

export interface AcknowledgeEntry {
  readonly logicalKey: string
  readonly actualInstanceId: string
  /** The operator's fresh observation of T3's Settings UI after the native create/adoption. */
  readonly observed: ReadonlyArray<ObservedRow>
}

/**
 * Pure per-row transition: record one reviewed create/adopt as an acknowledgment.
 * `acknowledgments` is the current set (the review's plus any recorded since),
 * so an interrupted series resumes row by row. Refuses anything not reviewed as
 * create/adopt, an id T3 did not newly generate, edited fields or a duplicate.
 */
export const acknowledge = (subject: Review, acknowledgments: ReadonlyArray<Acknowledgment>, entry: AcknowledgeEntry): Result.Result<ReadonlyArray<Acknowledgment>, T3ReviewError> => {
  const decision = subject.decisions.find((d) => d.logicalKey === entry.logicalKey)
  if (!decision) return refuse("T3_ACK_REFUSED", "logical key is not in the reviewed worksheet scope")
  if (decision.action !== "create" && decision.action !== "adopt") return refuse("T3_ACK_REFUSED", `logical key was reviewed as ${decision.action}, not create or adopt`)
  if (acknowledgments.some((a) => a.logicalKey === entry.logicalKey)) return refuse("T3_ACK_REFUSED", "logical key is already acknowledged")
  if (acknowledgments.some((a) => a.actualInstanceId === entry.actualInstanceId)) return refuse("T3_ACK_REFUSED", "T3 instance id is already acknowledged for another logical key")
  if (duplicate(entry.observed.map((o) => o.id)) !== undefined) return refuse("T3_ACK_REFUSED", "the fresh observation repeats a T3 instance id; review it before acknowledging")
  const current = entry.observed.find((o) => o.id === entry.actualInstanceId)
  if (!current || !exact(current, decision.binaryPath)) return refuse("T3_ACK_REFUSED", "the acknowledged T3 row is not currently observed with the exact owned fields")
  if (decision.action === "adopt" && entry.actualInstanceId !== decision.candidateId) return refuse("T3_ACK_REFUSED", "adoption must bind the reviewed candidate id")
  if (decision.action === "create" && subject.observedIds.includes(entry.actualInstanceId)) return refuse("T3_ACK_REFUSED", "a created row must have a T3 id that did not exist at review time")
  // Any other current row on this facade path, new or repointed since review, is a collision.
  if (entry.observed.some((o) => o.id !== entry.actualInstanceId && o.binaryPath === decision.binaryPath)) {
    return refuse("T3_ACK_REFUSED", "more than one new or existing T3 row uses this facade path; review the duplicate before acknowledging")
  }
  const record: Acknowledgment = {
    logicalKey: entry.logicalKey,
    actualInstanceId: entry.actualInstanceId,
    driver: "pi",
    binaryPath: decision.binaryPath,
    launchArgs: "",
    via: decision.action === "create" ? "created" : "adopted"
  }
  return Result.succeed([...acknowledgments, record].sort(byKey))
}
