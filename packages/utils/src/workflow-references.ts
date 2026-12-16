const REFERENCE_START = '<'
const REFERENCE_END = '>'
const REFERENCE_PATH_DELIMITER = '.'
const INVALID_REFERENCE_CHARS = /[+*/=<>!&|]/
const LEADING_REFERENCE_PATTERN = /^[<>=!\s]*$/
const ENV_REFERENCE_PATTERN = /\{\{[^{}\r\n]+\}\}/g

type WorkflowReferenceTokenKind = 'environment' | 'workflow'

export interface WorkflowReferenceToken {
  kind: WorkflowReferenceTokenKind
  value: string
  start: number
  end: number
}

/**
 * Whether `<block.….path>` reads a file's path in a Function's sandbox: three or more segments,
 * the last `path`. The run splices that path into code raw, even inside a string literal (it can
 * hold no quote), where any other reference is spliced as a literal of its value.
 */
export function isFilePathReference(reference: string): boolean {
  const segments = reference
    .slice(REFERENCE_START.length, -REFERENCE_END.length)
    .split(REFERENCE_PATH_DELIMITER)
  return segments.length >= 3 && segments.at(-1) === 'path'
}

/** Separates comparison characters before the final `<workflow.reference>` segment. */
export function splitWorkflowReferenceSegment(
  segment: string
): { leading: string; reference: string } | null {
  if (!segment.startsWith(REFERENCE_START) || !segment.endsWith(REFERENCE_END)) return null

  const lastOpenBracket = segment.lastIndexOf(REFERENCE_START)
  if (lastOpenBracket === -1) return null

  const leading = lastOpenBracket > 0 ? segment.slice(0, lastOpenBracket) : ''
  const reference = segment.slice(lastOpenBracket)
  if (!reference.startsWith(REFERENCE_START) || !reference.endsWith(REFERENCE_END)) return null

  return { leading, reference }
}

/** Distinguishes Sim workflow references from comparison expressions and stray angle brackets. */
export function isLikelyWorkflowReferenceSegment(segment: string): boolean {
  const split = splitWorkflowReferenceSegment(segment)
  if (!split) return false

  const { leading, reference } = split
  if (leading && !LEADING_REFERENCE_PATTERN.test(leading)) return false

  const inner = reference.slice(REFERENCE_START.length, -REFERENCE_END.length)
  if (!inner || inner.startsWith(' ')) return false
  if (/^\s*[<>=!]+\s*$/.test(inner) || /\s[<>=!]+\s/.test(inner)) return false
  if (/^[<>=!]+\s/.test(inner)) return false

  const dotIndex = inner.indexOf(REFERENCE_PATH_DELIMITER)
  if (dotIndex !== -1) {
    const beforeDot = inner.slice(0, dotIndex)
    const afterDot = inner.slice(dotIndex + REFERENCE_PATH_DELIMITER.length)
    return (
      !afterDot.includes(' ') &&
      !INVALID_REFERENCE_CHARS.test(beforeDot) &&
      !INVALID_REFERENCE_CHARS.test(afterDot)
    )
  }

  return !INVALID_REFERENCE_CHARS.test(inner) && !/^\d+$/.test(inner) && !/\s\d/.test(inner)
}

/**
 * Finds non-overlapping `{{ENV}}` and `<workflow.reference>` tokens in source order. A workflow
 * reference overlapping an env token is dropped. Linear: env tokens are sorted and disjoint, and
 * reference candidates start ever later (each `>` ends one), so one forward cursor over the env
 * tokens finds the only one a candidate can overlap. Reference tokens never overlap each other.
 */
export function findWorkflowReferenceTokens(source: string): WorkflowReferenceToken[] {
  const tokens: WorkflowReferenceToken[] = []

  for (const match of source.matchAll(ENV_REFERENCE_PATTERN)) {
    const start = match.index
    tokens.push({ kind: 'environment', value: match[0], start, end: start + match[0].length })
  }
  const environmentCount = tokens.length
  let environmentCursor = 0

  let candidateStart = -1
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === REFERENCE_START && candidateStart === -1) {
      candidateStart = index
      continue
    }
    if (character === '\r' || character === '\n') {
      candidateStart = -1
      continue
    }
    if (character !== REFERENCE_END || candidateStart === -1) continue

    const candidate = source.slice(candidateStart, index + REFERENCE_END.length)
    const split = splitWorkflowReferenceSegment(candidate)
    if (split && isLikelyWorkflowReferenceSegment(candidate)) {
      const start = candidateStart + split.leading.length
      const end = start + split.reference.length
      while (environmentCursor < environmentCount && tokens[environmentCursor].end <= start) {
        environmentCursor += 1
      }
      const overlapsEnvironment =
        environmentCursor < environmentCount && tokens[environmentCursor].start < end
      if (!overlapsEnvironment) {
        tokens.push({ kind: 'workflow', value: split.reference, start, end })
      }
    }
    candidateStart = -1
  }

  return tokens.sort((left, right) => left.start - right.start)
}

/**
 * Collects every string leaf in a nested value: the walk the reference and env-token audits over
 * block inputs share.
 */
export function collectStringLeaves(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) collectStringLeaves(item, out)
  else if (typeof value === 'object' && value !== null)
    for (const item of Object.values(value)) collectStringLeaves(item, out)
}

/** `text` with every reference and `{{ENV}}` token blanked to one space. */
export function withoutReferences(text: string): string {
  const parts: string[] = []
  let at = 0
  for (const token of findWorkflowReferenceTokens(text)) {
    if (token.start < at) continue
    parts.push(text.slice(at, token.start), ' ')
    at = token.end
  }
  parts.push(text.slice(at))
  return parts.join('')
}

/**
 * Names (lowercased, everything but letters and digits removed) whose value is a credential: header
 * names, properties, tool params, code variables and query parameters alike.
 */
const CREDENTIAL_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxyauthorization',
  'apikey',
  'xapikey',
  'apitoken',
  'xapitoken',
  'apisecret',
  'authtoken',
  'xauthtoken',
  'accesstoken',
  'xaccesstoken',
  'refreshtoken',
  'bearertoken',
  'privatetoken',
  'privatekey',
  'secretkey',
  'secretaccesskey',
  'clientsecret',
  'bottoken',
  'webhooksecret',
  'signingsecret',
  'password',
  'passwd',
  'token',
  'secret',
])

/** Whether `name` (`x-api-key`, `api_key`, `apiKey`) names a credential. */
export function isCredentialName(name: string): boolean {
  return CREDENTIAL_NAMES.has(name.toLowerCase().replace(/[^a-z0-9]/g, ''))
}
