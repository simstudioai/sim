import { escapeRegExp, hasRegexMetacharacter } from '@sim/utils/string'
import { MatcherInput, RE2JS } from 're2js'

/**
 * Linear-time matching for caller-supplied regex patterns.
 *
 * The built-in engine backtracks, so a pattern chosen by a caller can take
 * exponential time on input the same caller controls — `a*a*b` against a 10k
 * run of `a` measured 213s on JSC and 132s on V8. Anywhere that runs on a
 * shared event loop, that is a denial of service against every other tenant.
 *
 * Screening the pattern instead does not work. `safe-regex2` documents itself
 * as having false negatives and passes `(a|a)*b`; rejecting quantified groups
 * on top of it still passes `a*a*b`. Every syntactic rule only excludes the
 * shapes someone thought to enumerate, so the engine has to change instead.
 *
 * RE2 has no backtracking and matches in time linear in the input. Three costs
 * follow, and this module works to keep them off the caller:
 *
 * - **Syntax.** RE2 implements neither lookaround nor backreferences, and
 *   spells some escapes differently. `translateToRe2` bridges the mechanical
 *   differences and `compileLookaroundSplit` recovers the lookaround *split*
 *   idioms; genuine gaps return `null` so each caller decides how to degrade.
 * - **Throughput.** Measured 0.5–270ms per megabyte depending on the pattern,
 *   against roughly 0.04ms/MB for the built-in engine. Callers matching a
 *   pattern with no metacharacter should take `literalRegex` instead.
 * - **Program size.** Linear in the input still means multiplied by the compiled
 *   program, and counted repeats expand: `a{0,1000}` twenty times is 180
 *   characters and 40,000 instructions, which held 16 KB of text for 28s. The
 *   size cannot be screened, because large programs are usually cheap (a word
 *   list, a length check), so every search has a deadline and throws
 *   {@link RegexTimeoutError} past it.
 */
export interface LinearRegexOptions {
  ignoreCase?: boolean
  /** Longest one `test`, `find` or whole split may run. */
  timeoutMs?: number
}

/**
 * Longest pattern accepted. Compiling is synchronous too: 5 MB of pattern takes seconds. A literal
 * has no deadline, and one that nearly matches everywhere costs its length times the text's.
 */
const MAX_PATTERN_LENGTH = 10_000

/**
 * An ordinary pattern reads a megabyte in under a tenth of this, and an
 * 8,000-instruction length check finishes in an eighth. The margin is for a busy
 * host, since the clock also counts time the process was not running. Tens of
 * megabytes can run past it.
 */
const DEFAULT_TIMEOUT_MS = 2_000

/** Instructions an engine may visit between two looks at the clock, about 1ms of work. */
const STEPS_PER_CLOCK_CHECK = 100_000

/** A search stopped because it held the thread for its whole time limit. */
export class RegexTimeoutError extends Error {
  constructor() {
    super(
      'Regex pattern took too long to run on this text. Use smaller repeat counts or less text.'
    )
    this.name = 'RegexTimeoutError'
  }
}

/** A pattern refused because compiling or searching for it could hold the thread. */
export class RegexTooLongError extends Error {
  constructor() {
    super(
      `Regex pattern is too long. The limit is ${MAX_PATTERN_LENGTH.toLocaleString('en-US')} characters.`
    )
    this.name = 'RegexTooLongError'
  }
}

/**
 * Text that throws {@link RegexTimeoutError} when read past a deadline.
 *
 * Nothing else can stop a synchronous search. RE2JS accepts any character
 * sequence and reads one character per step, visiting at most the whole program
 * between reads. The exception is `RE2JS.test`, whose DFA first builds tables for
 * the whole program (3s for repeated `\p{L}`), so searches go through a matcher.
 */
class TimedText {
  readonly length: number
  private readonly deadline: number
  private readsUntilCheck: number

  constructor(
    private readonly text: string,
    timeoutMs: number,
    private readonly readsPerCheck: number
  ) {
    this.length = text.length
    this.deadline = performance.now() + timeoutMs
    this.readsUntilCheck = readsPerCheck
  }

  charCodeAt(index: number): number {
    this.readsUntilCheck -= 1
    if (this.readsUntilCheck <= 0) {
      this.readsUntilCheck = this.readsPerCheck
      this.assertInTime()
    }
    return this.text.charCodeAt(index)
  }

  /** Checks every call: a split can scan all of the remaining text once per match. */
  indexOf(search: string, from?: number): number {
    this.assertInTime()
    return this.text.indexOf(search, from)
  }

  substring(start: number, end?: number): string {
    return this.text.substring(start, end)
  }

  private assertInTime(): void {
    if (performance.now() >= this.deadline) throw new RegexTimeoutError()
  }
}

interface TimedProgram {
  program: RE2JS
  /** Wraps `text` for one search or split, starting its deadline. */
  timed(text: string): string
}

/** Compile `source`, already in RE2 syntax, or `null` when RE2 cannot represent it. */
function compileTimed(source: string, options: LinearRegexOptions): TimedProgram | null {
  let program: RE2JS
  try {
    program = RE2JS.compile(source, options.ignoreCase ? RE2JS.CASE_INSENSITIVE : 0)
  } catch {
    return null
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const readsPerCheck = Math.ceil(STEPS_PER_CLOCK_CHECK / program.programSize())
  return {
    program,
    timed: (text) =>
      MatcherInput.utf16(new TimedText(text, timeoutMs, readsPerCheck)).asCharSequence(),
  }
}

/**
 * Every method throws {@link RegexTimeoutError} past the time limit, except on a
 * `literalRegex`, which only the pattern length limits.
 */
export interface LinearRegex {
  /** Whether the pattern matches anywhere in `text`. */
  test(text: string): boolean
  /** Index of the first match in `text`, or -1. */
  find(text: string): number
  /**
   * Split `text` around every match.
   *
   * Follows `String.prototype.split` except that a trailing empty segment is
   * omitted — RE2 drops it, and every caller here discards empties anyway.
   */
  split(text: string): string[]
  iterateSplits(text: string): IterableIterator<string>
}

/** True when `pattern` has no metacharacter, so both engines behave identically. */
export function isPlainText(pattern: string): boolean {
  return !hasRegexMetacharacter(pattern)
}

/**
 * ECMAScript's `\s` as an RE2 character-class body.
 *
 * RE2's `\s` is ASCII-only (`[\t\n\f\r ]`), while ECMAScript's also covers
 * `\v`, NBSP, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000
 * and U+FEFF. Left untranslated, a `\s`-based document splitter silently stops
 * splitting on the non-breaking spaces that PDF, DOCX and HTML extraction put
 * everywhere — producing different chunks, and so different embeddings, for a
 * document that has not changed. Verified equivalent to ECMAScript `\s` across
 * a full sweep of the BMP.
 */
const JS_WHITESPACE_BODY = '\\t\\n\\v\\f\\r\\x{2028}\\x{2029}\\x{feff}\\p{Zs}'

/**
 * Rewrite the mechanical ECMAScript-vs-RE2 spelling differences.
 *
 * Two substitutions, both verified equivalent:
 * - `\s`/`\S` → the Unicode set above, so whitespace splitting is unchanged.
 * - `\uXXXX` → `\x{XXXX}`, RE2's spelling. Untranslated, RE2 rejects the
 *   pattern outright, which turns the ordinary way of writing a non-ASCII
 *   delimiter (`•`) into a hard failure.
 *
 * Scans with escape and character-class state so `\\s` (a literal backslash
 * followed by `s`) is left alone and `[\s\d]` splices the set body rather than
 * nesting a class. `\S` *inside* a class is left as RE2's ASCII form: negation
 * within a set cannot be spliced, and `[^\S\n]` is rare enough not to justify
 * a full class parser.
 */
function translateToRe2(pattern: string): string {
  let out = ''
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]

    if (char === '\\') {
      const next = pattern[i + 1]
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(pattern.slice(i + 2, i + 6))) {
        out += `\\x{${pattern.slice(i + 2, i + 6)}}`
        i += 5
        continue
      }
      if (next === 's') {
        out += inClass ? JS_WHITESPACE_BODY : `[${JS_WHITESPACE_BODY}]`
        i += 1
        continue
      }
      if (next === 'S' && !inClass) {
        out += `[^${JS_WHITESPACE_BODY}]`
        i += 1
        continue
      }
      out += next === undefined ? char : char + next
      i += 1
      continue
    }

    if (inClass) {
      if (char === ']') inClass = false
    } else if (char === '[') {
      inClass = true
    }
    out += char
  }
  return out
}

/** Index of the `)` closing the group opened at `open`, or -1. */
function closingParen(pattern: string, open: number): number {
  let depth = 0
  let inClass = false
  for (let i = open; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '\\') {
      i += 1
      continue
    }
    if (inClass) {
      if (char === ']') inClass = false
      continue
    }
    if (char === '[') inClass = true
    else if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

interface SplitShape {
  behind: string
  middle: string
  ahead: string
}

/**
 * True when `pattern` has a `|` outside any group or character class.
 *
 * A split shape cannot be decomposed when its middle alternates at the top
 * level: `(?<=\.)\s+|\n\n` means `((?<=\.)\s+)|(\n\n)`, so the assertion binds
 * to the first branch only. Rebuilding it as `(?:\.)(\s+|\n\n)` would require
 * the period before *either* branch — a silently different pattern. No grouping
 * fixes that, so such patterns are rejected rather than reshaped.
 */
function hasTopLevelAlternation(pattern: string): boolean {
  let depth = 0
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '\\') {
      i += 1
      continue
    }
    if (inClass) {
      if (char === ']') inClass = false
      continue
    }
    if (char === '[') inClass = true
    else if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === '|' && depth === 0) return true
  }
  return false
}

/**
 * Decompose a split pattern into `(?<=behind) middle (?=ahead)`, with either
 * assertion optional. Returns `null` when neither is present (the caller should
 * compile normally) or when the shape is anything else.
 */
function parseSplitShape(pattern: string): SplitShape | null {
  let rest = pattern
  let behind = ''

  if (rest.startsWith('(?<=')) {
    const close = closingParen(rest, 0)
    if (close === -1) return null
    behind = rest.slice(4, close)
    rest = rest.slice(close + 1)
  }

  let ahead = ''
  let depth = 0
  let inClass = false
  for (let i = 0; i < rest.length; i++) {
    const char = rest[i]
    if (char === '\\') {
      i += 1
      continue
    }
    if (inClass) {
      if (char === ']') inClass = false
      continue
    }
    if (char === '[') {
      inClass = true
      continue
    }
    if (char === ')') depth -= 1
    if (char !== '(') continue
    depth += 1
    if (depth !== 1 || !rest.startsWith('(?=', i)) continue
    const close = closingParen(rest, i)
    if (close !== rest.length - 1) continue
    ahead = rest.slice(i + 3, close)
    rest = rest.slice(0, i)
    break
  }

  if (!behind && !ahead) return null
  if (hasTopLevelAlternation(rest)) return null
  return { behind, middle: rest, ahead }
}

/**
 * Compile a lookaround *split* pattern onto RE2, which has no lookaround.
 *
 * Splitting never needs the assertion itself — only the span the delimiter
 * consumes. `(?<=X)Y(?=Z)` becomes `(?:X)(Y)(?:Z)`, and the span of group 1 is
 * exactly what `String.prototype.split` would remove. That covers every
 * combination in one rule: `(?=Z)` alone splits before a delimiter and keeps
 * it, `(?<=X)` alone splits after one, and `(?<=[.!?])\s+(?=[A-Z])` — the
 * sentence splitter — consumes the whitespace between them.
 *
 * Returns `null` for negative lookaround, backreferences, a middle that
 * alternates at the top level, or any body RE2 cannot represent. Throws
 * {@link RegexTooLongError} for a pattern over {@link MAX_PATTERN_LENGTH}.
 *
 * Two details make the reconstruction faithful rather than approximate. The
 * middle is captured by *name*, so a capturing group inside `behind` cannot
 * shift the index out from under it. And each iteration resumes the search at
 * the end of the previous delimiter rather than at the end of the whole match,
 * so the assertion text is not consumed — without that, every boundary whose
 * lookahead text doubles as the next boundary's lookbehind would be swallowed
 * (`(?<=\w)\s+(?=[A-Z])` over `A B C D` would split only half the gaps).
 *
 * Known divergence: a delimiter that self-overlaps — `(?<=aa)` over `aaaaa`,
 * or a single-character middle whose matches abut as in `(?<=\w).(?=\w)` —
 * yields fewer boundaries than the built-in engine. Matching every position
 * would mean restarting the scan one character past each match start, which is
 * quadratic on a multi-megabyte document and forfeits the linear guarantee
 * this module exists for. Delimiters that do not self-overlap — punctuation,
 * tags, whitespace between tokens — are exact, and
 * `linear-regex.test.ts` pins that.
 */
export function compileLookaroundSplit(
  pattern: string,
  options: LinearRegexOptions = {}
): LinearRegex | null {
  if (pattern.length > MAX_PATTERN_LENGTH) throw new RegexTooLongError()
  const shape = parseSplitShape(pattern)
  if (!shape) return null

  const behind = shape.behind ? `(?:${shape.behind})` : ''
  const ahead = shape.ahead ? `(?:${shape.ahead})` : ''
  const source = translateToRe2(`${behind}(?P<mid>${shape.middle})${ahead}`)

  const compiled = compileTimed(source, options)
  if (!compiled) return null
  const { program, timed } = compiled

  /** Span of the delimiter itself — what `String.prototype.split` removes. */
  const delimiterAt = (text: string, from: number): { start: number; end: number } | null => {
    const matcher = program.matcher(text)
    if (!matcher.find(from)) return null
    return { start: matcher.start('mid'), end: matcher.end('mid') }
  }

  const iterateSplits = function* (text: string): Generator<string> {
    const input = timed(text)
    let cursor = 0
    let searchFrom = 0
    while (searchFrom <= text.length) {
      const span = delimiterAt(input, searchFrom)
      if (!span) break
      searchFrom = span.end > span.start ? span.end : span.start + 1
      if (span.start < cursor || span.start >= text.length) continue
      if (span.start === cursor && span.end === cursor) continue
      yield text.slice(cursor, span.start)
      cursor = span.end
    }
    if (cursor < text.length || cursor === 0) yield text.slice(cursor)
  }

  return {
    test: (text) => program.matcher(timed(text)).find(),
    find: (text) => delimiterAt(timed(text), 0)?.start ?? -1,
    iterateSplits,
    split: (text) => Array.from(iterateSplits(text)),
  }
}

/**
 * Match `pattern` as an escaped literal on the built-in engine.
 *
 * Safe because an escaped literal cannot backtrack, and far quicker than RE2 —
 * worth taking whenever the pattern has no metacharacter to interpret, or as a
 * degradation path when RE2 rejects the syntax. Throws {@link RegexTooLongError}
 * for a pattern over {@link MAX_PATTERN_LENGTH}.
 */
export function literalRegex(pattern: string, options: LinearRegexOptions = {}): LinearRegex {
  if (pattern.length > MAX_PATTERN_LENGTH) throw new RegexTooLongError()
  const source = escapeRegExp(pattern)
  const caseFlag = options.ignoreCase ? 'i' : ''
  // Non-global, so `exec`/`test` keep no `lastIndex` between calls and one
  // instance is reusable — callers scan line-by-line, and recompiling per line
  // would dominate the cost.
  const scanner = new RegExp(source, caseFlag)
  return {
    test: (text) => scanner.test(text),
    find: (text) => {
      const match = scanner.exec(text)
      return match ? match.index : -1
    },
    iterateSplits: function* (text) {
      const splitter = new RegExp(source, `g${caseFlag}`)
      let cursor = 0
      for (const match of text.matchAll(splitter)) {
        yield text.slice(cursor, match.index)
        cursor = match.index + match[0].length
      }
      if (cursor < text.length || cursor === 0) yield text.slice(cursor)
    },
    split: (text) => text.split(new RegExp(source, `g${caseFlag}`)),
  }
}

/**
 * Compile `pattern` into a matcher that cannot backtrack.
 *
 * Returns `null` when RE2 cannot represent the pattern — invalid syntax, or
 * constructs RE2 does not implement (lookaround, backreferences, repeat counts
 * above 1000). Callers must handle `null` explicitly rather than silently
 * falling back to the built-in engine, which would reintroduce the exposure
 * this exists to remove. Throws {@link RegexTooLongError} for a pattern over
 * {@link MAX_PATTERN_LENGTH}: a caller that takes `null` as "search for the
 * literal text" would otherwise miss its matches.
 */
export function compileLinearRegex(
  pattern: string,
  options: LinearRegexOptions = {}
): LinearRegex | null {
  if (pattern.length > MAX_PATTERN_LENGTH) throw new RegexTooLongError()
  const compiled = compileTimed(translateToRe2(pattern), options)
  if (!compiled) return null
  const { program, timed } = compiled

  const iterateSplits = function* (text: string): Generator<string> {
    const matcher = program.matcher(timed(text))
    let cursor = 0
    while (matcher.find()) {
      const start = matcher.start()
      const end = matcher.end()
      yield text.slice(cursor, start)
      cursor = end
    }
    if (cursor < text.length || cursor === 0) yield text.slice(cursor)
  }

  return {
    test: (text) => program.matcher(timed(text)).find(),
    find: (text) => {
      const matcher = program.matcher(timed(text))
      return matcher.find() ? matcher.start() : -1
    },
    iterateSplits,
    split: (text) => program.split(timed(text)),
  }
}
