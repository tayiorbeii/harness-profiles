/**
 * Value-safe rendering of Schema issues: the rule message and the JSON
 * location (identifier-like keys only), never the rejected value.
 */
import type { SchemaIssue } from "effect"

/** Location segments shown verbatim: identifiers and camelCase field names; any other key is masked. */
const SAFE_SEGMENT = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|[a-z]+(?:[A-Z][a-z0-9]*)*)$/
const pointer = (segments: ReadonlyArray<PropertyKey>): string =>
  segments.reduce<string>(
    (out, key) =>
      typeof key === "number" ? `${out}[${key}]` : typeof key === "string" && key.length <= 64 && SAFE_SEGMENT.test(key) ? `${out}.${key}` : `${out}.*`,
    "$"
  )

const leafMessage = (issue: SchemaIssue.Issue): string | undefined => {
  switch (issue._tag) {
    case "Filter":
      return typeof issue.filter.annotations?.message === "string" ? issue.filter.annotations.message : leafMessage(issue.issue)
    case "InvalidValue":
    case "Forbidden":
      return typeof issue.annotations?.message === "string" ? issue.annotations.message : undefined
    case "InvalidType":
    case "AnyOf":
    case "OneOf":
      return typeof issue.ast.annotations?.message === "string" ? issue.ast.annotations.message : undefined
    case "MissingKey":
      return "missing required field"
    case "UnexpectedKey":
      return "unknown field"
    default:
      return undefined
  }
}

/** JSON location of the first issue. */
export const firstIssuePath = (issue: SchemaIssue.Issue): ReadonlyArray<PropertyKey> =>
  issue._tag === "Pointer"
    ? [...issue.path, ...firstIssuePath(issue.issue)]
    : issue._tag === "Composite"
    ? firstIssuePath(issue.issues[0])
    : issue._tag === "Filter" || issue._tag === "Encoding"
    ? firstIssuePath(issue.issue)
    : []

/** First issue as `<rule> (at <location>)`; never includes the rejected input. */
export const describeIssue = (issue: SchemaIssue.Issue, at: ReadonlyArray<PropertyKey> = []): string => {
  switch (issue._tag) {
    case "Pointer":
      return describeIssue(issue.issue, [...at, ...issue.path])
    case "Composite":
      return describeIssue(issue.issues[0], at)
    case "Encoding":
      return describeIssue(issue.issue, at)
    case "Filter":
      if (issue.filter.annotations?.message === undefined) return describeIssue(issue.issue, at)
  }
  return `${leafMessage(issue) ?? "invalid value"} (at ${pointer(at)})`
}
