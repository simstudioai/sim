import { sanitizeForJsonb, truncateAtCodePoint } from '@sim/utils/string'
import { TOKEN_PATTERNS } from '@sim/workflow-code/token-patterns'

/** The most text the assistant's memory keeps in one part. */
const PART_LENGTH = 100_000
/** A document is kept up to this many full parts' worth of text, and says where it was cut. */
const MAX_PARTS = 10
const CUT_NOTE = '\n[The rest is too long to keep]'
/** Ends a discussion with more comments than are read, which its length alone does not show. */
export const MORE_COMMENTS_NOTE = '[There are more comments, which are not kept here]'
const REDACTED = '[REDACTED]'

/** Each shape a credential can have by itself, wherever in a sentence it was pasted. */
const SECRETS: ReadonlyArray<[pattern: RegExp, replacement: string]> = [
  /** A whole private key, PEM or armored PGP, to its end or the end of the text. */
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
    REDACTED,
  ],
  ...TOKEN_PATTERNS.map(({ source, flags }): [RegExp, string] => [
    new RegExp(source, `${flags}g`),
    REDACTED,
  ]),
  /** An authorization header or property: a quoted value whole, else what follows its scheme. */
  [
    /\b((?:proxy-)?authorization["']?[ \t]*:[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`)/gi,
    `$1${REDACTED}`,
  ],
  [
    /\b((?:proxy-)?authorization["']?[ \t]*:[ \t]*(?:[a-z]+[ \t]+)?)(?:\[REDACTED\]|\S+?(?=["'`,}\]]{0,3}(?:\s|$)))/gi,
    `$1${REDACTED}`,
  ],
  /** A variable that names its value a secret, as in a pasted `.env` file. */
  [
    /\b(?=[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|KEY|CREDENTIALS?))([A-Z0-9_]+[ \t]*(?:=(?![=>])|:)[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\S+)/g,
    `$1${REDACTED}`,
  ],
  /** The same in a snake_case name, as in a config file: `db_password`, `aws_secret_access_key`. */
  [
    /\b(?=[a-z0-9]*_)(?=(?:[a-z0-9]+_)*(?:password|passwd|pwd|secret|token|key|credentials?)(?![a-z0-9]))([a-z0-9_]+[ \t]*(?:=(?![=>])|:)[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s"',}]+)/gi,
    `$1${REDACTED}`,
  ],
  /**
   * The same in a camelCase name, as in code or unquoted config: `dbPassword`, `secretKey`. An
   * assignment only, so `token === null` and `token => f(token)` read as they are.
   */
  [
    /\b(?=(?:[a-z][a-zA-Z0-9]*(?:Password|Passwd|Pwd|Secret|Token|Credentials?|(?:Api|Private|Access|Secret|Signing|Client)Key)|(?:api|private|access|secret|signing|client)Key)(?![a-zA-Z0-9]))([a-z][a-zA-Z0-9]*[ \t]*(?:=(?![=>])|:)[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s"',}]+)/g,
    `$1${REDACTED}`,
  ],
  /** A quoted key, as in JSON or YAML: `"token": "…"`. */
  [
    /((["'])(?=[a-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credentials?))[a-z0-9_-]+\2[ \t]*:[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\[REDACTED\]|[^\s,}\]]+)/gi,
    `$1${REDACTED}`,
  ],
  [
    /\b((?:password|passwd|pwd|api[ _-]?key|access[ _-]?token|client[ _-]?secret)(?:\*\*|__)?["']?[ \t]*(?:=(?![=>])|:)(?:\*\*|__)?[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\[REDACTED\]|[^\s"'&]+?(?=[,}\]]{0,3}(?:[\s"'&]|$)))/gi,
    `$1${REDACTED}`,
  ],
  /**
   * A bare `token` or `secret`, which also start titles and sentences ("Token: expiry handling"),
   * so an unquoted value counts only where it looks like one: a digit among six or more
   * characters, or twenty or more.
   */
  [
    /\b((?:token|secret)(?:\*\*|__)?["']?[ \t]*(?:=(?![=>])|:)(?:\*\*|__)?[ \t]*)(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\[REDACTED\]|(?=[^\s"'&,}\]]*\d)[^\s"'&,}\]]{6,}|[^\s"'&,}\]]{20,})/gi,
    `$1${REDACTED}`,
  ],
  /**
   * The password in an address: `postgres://user:…@host`. It starts only where a run of scheme
   * characters starts, so a long run of them is scanned once, not once from each of its letters.
   */
  [/(?<![a-z0-9+.-])([0-9+.-]*[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${REDACTED}@`],
  [/([?&](?:token|key|sig|signature|secret|code)=)[^\s&#]+/gi, `$1${REDACTED}`],
]

/**
 * Takes credentials out of text before any of it leaves for the assistant's memory, and leaves the
 * rest readable, unlike the redaction of logs, which would rather lose a sentence.
 */
export function withoutSecrets(text: string): string {
  return SECRETS.reduce((left, [pattern, replacement]) => left.replace(pattern, replacement), text)
}

/** How far past the cut text is still read for credentials, so one the cut runs through is found whole. */
const CUT_MARGIN = 10_000
/** Past this much text, reading a document further adds nothing that is kept. */
export const MAX_READ_CHARACTERS = PART_LENGTH * MAX_PARTS + CUT_MARGIN

/**
 * The text the memory is given of a document: without credentials, and in parts. Text past what is
 * kept is dropped first, so a large file costs no more than what is kept of it.
 */
export function partsOf(text: string): string[] {
  const kept = truncateAtCodePoint(text, MAX_READ_CHARACTERS, '')
  return splitContent(withoutSecrets(sanitizeForJsonb(kept)), kept.length < text.length)
}

/**
 * Cuts text into parts at line ends where it can, and never through a character. Text cut before
 * it got here says so too, though redaction may have left it short of the limit.
 */
function splitContent(text: string, isCut: boolean): string[] {
  /**
   * Past the read's cut, its last stretch is dropped too, where a credential the cut ran through
   * would be too short now for its pattern.
   */
  const limit = PART_LENGTH * MAX_PARTS - CUT_NOTE.length
  const end = isCut ? Math.min(limit, Math.max(0, text.length - CUT_MARGIN)) : limit
  const whole = text.length > end ? truncateAtCodePoint(text, end, CUT_NOTE) : text
  const parts: string[] = []
  for (let start = 0; start < whole.length;) {
    const window = whole.slice(start, start + PART_LENGTH)
    const isLast = start + PART_LENGTH >= whole.length
    const line = isLast ? -1 : window.lastIndexOf('\n')
    const part =
      line > PART_LENGTH / 2
        ? window.slice(0, line + 1)
        : truncateAtCodePoint(whole.slice(start, start + PART_LENGTH + 1), PART_LENGTH, '')
    parts.push(part)
    start += part.length
  }
  return parts.filter((part) => part.trim())
}
