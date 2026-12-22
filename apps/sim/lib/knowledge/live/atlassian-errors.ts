import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'

/** Messages one refusal keeps, and characters per message: enough to name what to fix. */
const MAX_MESSAGES = 3
const MAX_MESSAGE_LENGTH = 300

/**
 * Why Jira or Confluence refused a query, from its 400 or 422 body in any of the shapes
 * `parseAtlassianErrorMessage` reads: `errorMessage`, `errorMessages`, per-field `errors`, an
 * `errors` list of titles and details, or `message`.
 */
export function atlassianErrorMessages(body: unknown): string[] {
  const data = toRecord(body)
  const errors = Array.isArray(data.errors)
    ? data.errors.map((entry) => {
        const { title, detail } = toRecord(entry)
        return [title, detail].map(toStringOrNull).filter(Boolean).join(': ')
      })
    : Object.entries(toRecord(data.errors)).map(([field, message]) =>
        toStringOrNull(message) ? `${field}: ${message}` : null
      )
  return [data.errorMessage, ...toArray(data.errorMessages), ...errors, data.message]
    .map((message) => toStringOrNull(message)?.trim())
    .filter((message): message is string => Boolean(message))
    .slice(0, MAX_MESSAGES)
    .map((message) => message.slice(0, MAX_MESSAGE_LENGTH))
}

/** Kinds of refusal, matched in order, each with words that name it without quoting the provider. */
const REJECTION_KINDS: ReadonlyArray<readonly [kind: string, pattern: RegExp, hint: string]> = [
  ['syntax', /error in the (jql|cql) query|could not parse/i, 'The query has a syntax error.'],
  ['unbounded', /unbounded/i, 'The query needs a search condition, not only ORDER BY.'],
  [
    'unknown_field',
    /field .* does not exist/i,
    'A field does not exist or this account cannot see it.',
  ],
  ['unknown_value', /the value .* does not exist/i, 'A value does not exist for its field.'],
  ['unsupported_operator', /operator/i, 'A field does not support the operator used.'],
  ['unknown_function', /function/i, 'A function is unknown or used wrongly.'],
  [
    'text_unsearchable',
    /empty string|stop ?words?|reserved/i,
    'A text search holds only words the index ignores.',
  ],
]

const rejectionKind = (message: string) =>
  REJECTION_KINDS.find(([, pattern]) => pattern.test(message))

/** The kind of each refusal message, for diagnostics that must not hold query text. */
export function atlassianRejectionKinds(messages: readonly string[]): string[] {
  return messages.map((message) => rejectionKind(message)?.[0] ?? 'other')
}

/** What each recognized refusal means, in words of Sim's own that quote nothing from the query. */
export function atlassianRejectionHints(messages: readonly string[]): string[] {
  return [
    ...new Set(
      messages.map((message) => rejectionKind(message)?.[2]).filter((hint) => hint !== undefined)
    ),
  ]
}
