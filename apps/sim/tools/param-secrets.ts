import { isPlainRecord } from '@sim/utils/object'
import {
  isSensitiveKey,
  REDACTED_MARKER,
  redactExactSensitiveValues,
  redactKnownSensitiveValues,
} from '@/lib/core/security/redaction'
import { isNonIdentifyingSecretLiteral } from '@/executor/utils/resolved-secret-match-policy'

/** Nesting a secret scan follows before it refuses to vouch for a payload. */
const MAX_SCAN_DEPTH = 100

/** Thrown when params nest too deeply to be scanned for secrets; the caller records nothing. */
export class SecretScanDepthError extends Error {
  constructor() {
    super('Tool call params are nested too deeply to scan for secrets')
    this.name = 'SecretScanDepthError'
  }
}

function checkScanDepth(depth: number): void {
  if (depth > MAX_SCAN_DEPTH) throw new SecretScanDepthError()
}

/** The object or array a JSON string encodes (a request body typed as JSON), if it is one. */
function parseStructuredString(value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether `key` holds a secret in `record`: a credential-named key, or the `Value` of a table row
 * whose `Key` names one (an `Authorization` row in a block's headers table).
 */
function isSecretField(record: Record<string, unknown>, key: string): boolean {
  if (isSensitiveKey(key)) return true
  return key === 'Value' && typeof record.Key === 'string' && isSensitiveKey(record.Key)
}

/**
 * The secret values in `params`: every string under a credential-named field at any depth (an
 * access token, a hosted key, an MCP argument named `apiKey`, an `Authorization` header row), and
 * whatever was typed into a top-level password field, whatever the field is called. A value too
 * short to identify a secret ({@link isNonIdentifyingSecretLiteral}) is masked only by its field,
 * so a one-letter `reset_token` column never rewrites the rest of a row, unless `keepShort`.
 */
function collectSecretValues(
  params: unknown,
  passwordFields: ReadonlySet<string>,
  found: Set<string>,
  { keepShort = false }: { keepShort?: boolean } = {}
): void {
  const collectStrings = (value: unknown, depth: number): void => {
    checkScanDepth(depth)
    if (typeof value === 'string') {
      if (keepShort || !isNonIdentifyingSecretLiteral(value)) found.add(value)
    } else if (Array.isArray(value)) {
      for (const item of value) collectStrings(item, depth + 1)
    } else if (isPlainRecord(value)) {
      for (const item of Object.values(value)) collectStrings(item, depth + 1)
    }
  }
  const visit = (value: unknown, depth: number): void => {
    checkScanDepth(depth)
    if (typeof value === 'string') {
      const structured = parseStructuredString(value)
      if (structured !== undefined) visit(structured, depth + 1)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (!isPlainRecord(value)) return
    for (const [key, item] of Object.entries(value)) {
      if (isSecretField(value, key) || (depth === 0 && passwordFields.has(key))) {
        collectStrings(item, depth + 1)
      } else {
        visit(item, depth + 1)
      }
    }
  }
  visit(params, 0)
}

const NO_PASSWORD_FIELDS: ReadonlySet<string> = new Set()

/** The strings a credential field holds anywhere in `structured`, whatever their length. */
function fieldSecretsOf(structured: unknown): Set<string> {
  const found = new Set<string>()
  collectSecretValues(structured, NO_PASSWORD_FIELDS, found, { keepShort: true })
  return found
}

/** A JSON text's strings, each marked when it is an object member's key. */
const JSON_STRING = /"(?:[^"\\]|\\.)*"(\s*:)?/g

/** How many object members `value` holds at any depth; throws past {@link MAX_SCAN_DEPTH}. */
function memberCount(value: unknown, depth = 0): number {
  checkScanDepth(depth)
  if (Array.isArray(value))
    return value.reduce((sum: number, item) => sum + memberCount(item, depth + 1), 0)
  if (!isPlainRecord(value)) return 0
  return Object.values(value).reduce(
    (sum: number, item) => sum + 1 + memberCount(item, depth + 1),
    0
  )
}

/**
 * Whether the JSON text repeats a key in some object. `JSON.parse` keeps only a repeated key's last
 * value, so the text holds values its parsed structure does not show, and it cannot be vouched for.
 */
function repeatsKey(text: string, structured: unknown): boolean {
  let keys = 0
  for (const [, colon] of text.matchAll(JSON_STRING)) if (colon) keys++
  return keys > memberCount(structured)
}

/**
 * A JSON string with its credential fields masked. Each string value is replaced in the original
 * text, so its formatting and any number `JSON.parse` would round (a 64-bit id) survive. When that
 * cannot reproduce the masked structure (a numeric PIN, an escaped value), the masked structure is
 * re-serialized instead, as is text that repeats a key.
 */
function redactStructuredString(
  value: string,
  structured: unknown,
  redactString: (value: string) => string,
  depth: number
): string {
  const maskedStructure = JSON.stringify(
    redactCredentials(structured, redactString, NO_PASSWORD_FIELDS, depth)
  )
  if (repeatsKey(value, structured)) return maskedStructure
  if (maskedStructure === JSON.stringify(structured)) return value
  let masked = value
  for (const secret of fieldSecretsOf(structured)) {
    masked = masked.split(JSON.stringify(secret)).join(JSON.stringify(REDACTED_MARKER))
  }
  masked = redactString(masked)
  return JSON.stringify(parseStructuredString(masked)) === maskedStructure
    ? masked
    : maskedStructure
}

function redactCredentials(
  value: unknown,
  redactString: (value: string) => string,
  passwordFields: ReadonlySet<string>,
  depth = 0
): unknown {
  checkScanDepth(depth)
  if (typeof value === 'string') {
    const structured = parseStructuredString(value)
    return structured === undefined
      ? redactString(value)
      : redactStructuredString(value, structured, redactString, depth + 1)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactCredentials(item, redactString, passwordFields, depth + 1))
  }
  if (!isPlainRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSecretField(value, key) || (depth === 0 && passwordFields.has(key))
        ? REDACTED_MARKER
        : redactCredentials(item, redactString, passwordFields, depth + 1),
    ])
  )
}

/**
 * `value` with every credential-named field and top-level password field masked, and each secret
 * those fields hold in any of `sources` masked wherever it reappears in `value`, under any field.
 * Throws {@link SecretScanDepthError} when either nests too deeply to vouch for.
 */
export function maskParamSecrets(
  value: unknown,
  options: {
    /** The params whose credential and password fields hold the secrets to find. */
    sources: readonly Record<string, unknown>[]
    /** Top-level fields masked by name: the calling blocks' password fields. */
    passwordFields: ReadonlySet<string>
    /** Values masked wherever they appear, whatever field carried them. */
    knownSecrets?: readonly string[]
    /**
     * Also mask strings that merely look like credentials (`Bearer …`, `sk-…`), whatever they
     * hold. Off for a record people read as data, such as a tool call's arguments.
     */
    maskCredentialPatterns?: boolean
  }
): unknown {
  const found = new Set<string>()
  for (const source of options.sources) {
    collectSecretValues(source, options.passwordFields, found)
  }
  for (const secret of options.knownSecrets ?? []) {
    if (!isNonIdentifyingSecretLiteral(secret)) found.add(secret)
  }
  const secrets = [...found]
  const redactString = options.maskCredentialPatterns
    ? (text: string) => redactExactSensitiveValues(text, secrets)
    : secrets.length > 0
      ? (text: string) => redactKnownSensitiveValues(text, secrets)
      : (text: string) => text
  return redactCredentials(value, redactString, options.passwordFields)
}
