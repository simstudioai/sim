import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs'
import { isRecordLike } from '@sim/utils/object'
import { CLI_CONTRACT } from '../contract/commands'
import type { BodyVariantSpec, CommandSpec, FlagSpec } from '../contract/types'
import { embedStore } from '../embed-context'
import { V2_OPERATIONS, type V2OperationName } from '../generated/v2-api'
import { type QueryValue, SimApiError } from '../http/client'
import { embeddedFileContent } from '../transfer/local-file'
import { camel, kebab } from './derive'
import type { OperationSpec } from './types'

type JsonShape = 'object' | 'array'

const JSON_SHAPE_EXAMPLES: Readonly<Record<JsonShape, string>> = {
  array: `'[{"key":"value"}]'`,
  object: `'{"key":"value"}'`,
}

function jsonShape(value: unknown): JsonShape | undefined {
  if (Array.isArray(value)) return 'array'
  if (isRecordLike(value)) return 'object'
  return undefined
}

/**
 * The refusal for a JSON flag given the wrong shape, stating what came in and a value of the
 * right one. An object wrapping the value under the field's own name (`--operations
 * '{"operations":[…]}'`) is named as such, but never unwrapped: guessing which part the caller
 * meant is the server's write to make.
 */
function wrongJsonShape(
  flag: string,
  kind: JsonShape,
  property: string,
  parsed: unknown,
  example = JSON_SHAPE_EXAMPLES[kind]
): string {
  const shape = jsonShape(parsed)
  const got = shape ? `a JSON ${shape}` : parsed === null ? 'null' : `a JSON ${typeof parsed}`
  const base = `${flag} must be a JSON ${kind}, e.g. ${flag} ${example}; got ${got}.`
  return isRecordLike(parsed) && jsonShape(parsed[property]) === kind
    ? `${base} Pass the ${kind} under its "${property}" key itself, not the object wrapping it.`
    : base
}

/**
 * The refusal for a body variant given the wrong JSON shape, naming the variant that takes the
 * shape that came in. Neither `--rows '{"rows":[...]}'` nor a single-row `--rows` is reshaped.
 */
function bodyVariantShapeError(
  variant: BodyVariantSpec,
  parsed: unknown,
  variants: readonly BodyVariantSpec[]
): string {
  const base = wrongJsonShape(`--${variant.name}`, variant.kind, variant.property, parsed)
  if (isRecordLike(parsed) && jsonShape(parsed[variant.property]) === variant.kind) return base
  const shape = jsonShape(parsed)
  const other =
    shape && variants.find((candidate) => candidate !== variant && candidate.kind === shape)
  return other ? `${base} For that shape use --${other.name}.` : base
}

/**
 * The refusal for an array field given an object, or an object field given an array, with the
 * shape it takes, so the server's `expected array, received object` does not cost a round trip
 * without saying what to send. Null for any other value, which is the server's to judge.
 */
function shapeRefusal(
  field: FieldSpec,
  flag: FlagSpec,
  flagName: string,
  property: string,
  value: unknown
): string | null {
  if ((field.kind !== 'array' && field.kind !== 'object') || flag.list) return null
  const shape = jsonShape(value)
  if (shape === undefined || shape === field.kind) return null
  return wrongJsonShape(`--${flagName}`, field.kind, property, value, flag.example)
}

/**
 * The shape refusal of the first body field typed inline as JSON (`--operations '{…}'`, not
 * `@file` or `@-`, which are read only once the command is confirmed), so a refusal for a missing
 * `--yes` names the shape mistake beside it and one retry fixes both.
 */
export function inlineShapeRefusal(
  operation: V2OperationName,
  flags: Record<string, unknown>
): string | null {
  const { body } = V2_OPERATIONS[operation] as OperationSpec
  for (const [field, descriptor] of Object.entries(body ?? {})) {
    const flagName = flagNameFor(operation, field)
    const raw = flags[camel(flagName)]
    if (typeof raw !== 'string' || raw.startsWith('@')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    const refusal = shapeRefusal(descriptor, flagSpecFor(operation, field), flagName, field, parsed)
    if (refusal) return refusal
  }
  return null
}

/** One request field, as the generator describes it. */
export interface FieldSpec {
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'array' | 'object' | 'unknown'
  required?: boolean
  /** Numeric fields can represent JSON null without changing literal string flags. */
  nullable?: true
  /** Words a numeric field accepts in place of a number, such as `unlimited`. */
  keywords?: readonly string[]
  values?: readonly string[]
  default?: unknown
  /** The largest value the API accepts for a numeric field, when the contract bounds it. */
  maximum?: number
  /** The field's `.describe()` from the route contract, used as `--help` text. */
  describe?: string
}

/**
 * The workspace never becomes a flag.
 *
 * It is the one field every workspace-scoped operation declares, and it comes
 * from the profile — surfacing it as `--workspace-id` on 30-odd commands would
 * duplicate the global `--workspace` and invite the two to disagree.
 */
export const PROFILE_INJECTED_FIELD = 'workspaceId'

/** Whether this path segment comes from the active profile's workspace. */
export function isProfileWorkspacePath(commandSpec: CommandSpec, param: string): boolean {
  return commandSpec.profileWorkspacePath === true && param === PROFILE_INJECTED_FIELD
}

/**
 * The slot a cursor-paginated operation carries its `cursor` field in.
 *
 * Pagination, not the name of a field, is what makes `limit` a page size. It
 * lives here rather than beside its reader in `execute.ts` because `options.ts`
 * has to ask the same question while it builds the flag, and importing
 * `execute.ts` from `options.ts` would close a module cycle — `execute.ts`
 * already reads `DEFAULT_PAGE_SIZE` from `options.ts`.
 */
export function cursorSlot(
  operationSpec: Pick<OperationSpec, 'query' | 'body'>
): 'query' | 'body' | null {
  if (operationSpec.query && 'cursor' in operationSpec.query) return 'query'
  if (operationSpec.body && 'cursor' in operationSpec.body) return 'body'
  return null
}

/** Kinds the CLI can only accept as a JSON string. */
const JSON_KINDS = new Set(['object', 'array', 'unknown'])

/** Kinds read through `Number`, where a blank does not survive: `Number('')` is `0`. */
const NUMERIC_KINDS: ReadonlySet<FieldSpec['kind']> = new Set(['number', 'integer'])

export function flagSpecFor(operation: V2OperationName, field: string): FlagSpec {
  return CLI_CONTRACT[operation]?.flags?.[field] ?? {}
}

/** The undocumented spellings a flag also answers to: former names, then hidden aliases. */
export function otherSpellings(flag: FlagSpec): { name: string; renamed: boolean }[] {
  return [
    ...(flag.renamedFrom ?? []).map((name) => ({ name, renamed: true })),
    ...(flag.hiddenAliases ?? []).map((name) => ({ name, renamed: false })),
  ]
}

/** The refusal when a flag is given under its documented name and another spelling at once. */
export function bothSpellingsRefusal(other: string, renamed: boolean, current: string): string {
  return `--${other} is ${renamed ? 'the former name' : 'another spelling'} of --${current}; pass one, not both`
}

/** The list field whose values may also follow the command as arguments, if any. */
export function trailingListField(commandSpec: CommandSpec): string | undefined {
  return Object.entries(commandSpec.flags ?? {}).find(([, flag]) => flag.trailing)?.[0]
}

/**
 * Long and short flags the root program has already claimed.
 *
 * Commander matches the root's own options across the whole of argv, including
 * after a subcommand name, so a leaf that declares one of these never sees what
 * the caller typed. The two failure modes differ only in how loud they are:
 * `--version` and `--help` terminate, so `sim workflows rollback wf_1 --version
 * 1` printed the CLI version and exited `0` without issuing a request; the
 * root's value flags do not terminate, so a colliding leaf simply reads
 * `undefined` and acts as though the flag were never typed.
 */
export const RESERVED_PROGRAM_FLAGS: ReadonlySet<string> = new Set([
  '--version',
  '-V',
  '--help',
  '-h',
  '--profile',
  '-P',
  '--endpoint',
  '--workspace',
  '-w',
  '--output',
])

/**
 * Spellings a derived flag name is moved to when it would be shadowed.
 *
 * Only the name the CLI derives is rewritten. A name the contract states
 * outright is left as written and caught by the build-time collision check
 * instead — an explicit spelling is somebody's decision, and quietly serving a
 * different flag than the one they wrote is how the shadowing went unnoticed in
 * the first place.
 */
const RESERVED_FLAG_REPLACEMENTS: Readonly<Record<string, string>> = {
  version: 'to-version',
}

/** The flag name a field is exposed under, honouring any contract override. */
export function flagNameFor(operation: V2OperationName, field: string): string {
  const declared = flagSpecFor(operation, field).name
  if (declared) return declared
  const derived = kebab(field)
  return RESERVED_FLAG_REPLACEMENTS[derived] ?? derived
}

/** The named option used for a path parameter that is contextual rather than primary. */
export function pathFlagNameFor(commandSpec: CommandSpec, param: string): string {
  return commandSpec.pathFlags?.[param]?.name ?? kebab(param)
}

export function takesJson(field: FieldSpec, flag: FlagSpec): boolean {
  // `rowCap` builds the object itself from a typed number, so the field's
  // object kind must not pull the flag back into the JSON form it replaces.
  if (flag.rowCap) return false
  return flag.json === true || JSON_KINDS.has(field.kind)
}

/** The route's ceiling on `limit.max`; stated here so the refusal can name it. */
const MAX_ROW_CAP = 1_000_000

/** Reads `--max-rows 100` as the `{ type: 'rows', max: 100 }` the route declares. */
function coerceRowCap(raw: unknown, flagName: string): { type: 'rows'; max: number } {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > MAX_ROW_CAP) {
    throw new SimApiError(
      `--${flagName} must be a whole number between 1 and ${MAX_ROW_CAP.toLocaleString('en-US')}`,
      0
    )
  }
  return { type: 'rows', max: value }
}

/**
 * Drains stdin synchronously.
 *
 * `readFileSync(0)` looks like the obvious way to do this and fails on the one
 * case that matters: a pipe is opened non-blocking, so a single read of an
 * upstream process that has not written yet returns EAGAIN rather than waiting,
 * and `export … | import --workflow @-` died with a raw stack trace. Reading in
 * a loop and treating EAGAIN as "not ready yet" is what makes a pipe work.
 *
 * `Atomics.wait` is the only synchronous sleep available; without it the retry
 * spins a core for as long as the writer takes.
 */
const MAX_JSON_ARGUMENT_BYTES = 10 * 1024 * 1024

function readArgumentDescriptor(descriptor: number): string {
  const idle = new Int32Array(new SharedArrayBuffer(4))
  const buffer = Buffer.alloc(64 * 1024)
  const chunks: Buffer[] = []
  let bytes = 0

  for (;;) {
    let read: number
    try {
      read = readSync(descriptor, buffer, 0, buffer.length, null)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EAGAIN') {
        Atomics.wait(idle, 0, 0, 5)
        continue
      }
      // Some platforms report end-of-input on a pipe as EOF rather than 0.
      if (code === 'EOF') break
      throw error
    }
    if (read === 0) break
    bytes += read
    if (bytes > MAX_JSON_ARGUMENT_BYTES) throw new SimApiError('JSON input exceeds 10 MiB', 0)
    chunks.push(Buffer.from(buffer.subarray(0, read)))
  }

  return decodeArgumentBytes(Buffer.concat(chunks))
}

/**
 * Decodes UTF-8, or UTF-16LE when the bytes start with its byte-order mark, and drops the mark.
 * Windows PowerShell 5.1 writes `>` redirects as UTF-16LE and `Out-File -Encoding utf8` with a
 * UTF-8 mark, so a file saved from `sim … > workflow.json` would otherwise not parse as JSON.
 */
function decodeArgumentBytes(bytes: Buffer): string {
  const utf16le = bytes[0] === 0xff && bytes[1] === 0xfe
  return new TextDecoder(utf16le ? 'utf-16le' : 'utf-8').decode(bytes)
}

/**
 * Resolves a flag argument that may name a file instead of carrying its value
 * inline.
 *
 * `@path` reads the file and `@-` reads stdin, the curl convention. A workflow
 * export is hundreds of lines, and the shell makes passing that literally
 * unpleasant — unquoted `$(cat f.json)` word-splits into broken JSON, and the
 * quoted form is easy to get wrong. JSON never starts with `@`; primitive list
 * flags reserve it for this explicit file-input form.
 *
 * A value that genuinely starts with `@` is written `@@`, and only the leading
 * `@` is dropped. The escape lives here rather than in any one command so that
 * every `@`-aware flag inherits it: without it `--tag @urgent` has no spelling
 * at all, because it can only be read as a request to open a file named
 * `urgent`.
 */
/**
 * Points at `@@` when an `@value` names nothing on disk.
 *
 * `--allowed-emails @example.org` is the natural spelling of a domain pattern
 * and reads here as a request to open a file, and "cannot read example.org"
 * alone gives no clue the value has a literal spelling at all. Gated on ENOENT
 * so a real file that cannot be read (EACCES, EISDIR) is not answered with
 * advice about escaping.
 */
function literalAtHint(error: unknown, path: string): string {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
    ? `. To pass the literal value @${path}, write @@${path}`
    : ''
}

/** Whether an argument names a file (`@path`, `@-`) rather than a value: `@@x` is the literal `@x`. */
export function namesFile(raw: string): boolean {
  return raw.startsWith('@') && !raw.startsWith('@@')
}

export async function readArgumentSource(
  raw: string,
  flagName: string
): Promise<{ text: string; from: string }> {
  if (Buffer.byteLength(raw, 'utf8') > MAX_JSON_ARGUMENT_BYTES)
    throw new SimApiError(`--${flagName} exceeds the 10 MiB JSON input limit`, 0)
  if (!namesFile(raw)) return { text: raw.startsWith('@@') ? raw.slice(1) : raw, from: '' }

  // An embedded run executes in-process on the hosting server, so a raw file
  // path here would read the SERVER's filesystem with argv the model controls.
  // Read through the host's callback only after this flag consumes a file.
  const embedded = embedStore.getStore()
  if (embedded) {
    if (raw === '@-')
      throw new SimApiError(
        `--${flagName}: this invocation has no stdin; use @path or an inline value`,
        0
      )
    const content = await embeddedFileContent(embedded, raw)
    if (Buffer.byteLength(content) > MAX_JSON_ARGUMENT_BYTES)
      throw new SimApiError(`--${flagName} exceeds the 10 MiB JSON input limit`, 0)
    return {
      text:
        typeof content === 'string'
          ? content
          : new TextDecoder('utf-8', { fatal: true }).decode(content),
      from: ' (read from your machine)',
    }
  }

  const path = raw.slice(1)
  if (path === '-') {
    if (process.stdin.isTTY) {
      throw new SimApiError(`--${flagName} @- reads stdin, but nothing is piped in`, 0)
    }
    try {
      return { text: readArgumentDescriptor(0), from: ' (read from stdin)' }
    } catch (error) {
      throw new SimApiError(`--${flagName} cannot read stdin: ${(error as Error).message}`, 0)
    }
  }

  try {
    const descriptor = openSync(path, 'r')
    try {
      if (fstatSync(descriptor).size > MAX_JSON_ARGUMENT_BYTES)
        throw new SimApiError('JSON input exceeds 10 MiB', 0)
      return { text: readArgumentDescriptor(descriptor), from: ` (read from ${path})` }
    } finally {
      closeSync(descriptor)
    }
  } catch (error) {
    throw new SimApiError(
      `--${flagName} cannot read ${path}: ${(error as Error).message}${literalAtHint(error, path)}`,
      0
    )
  }
}

/** How a list flag reads one value as entries ({@link FlagSpec.listValues}). */
export function listValuesOf(flag: FlagSpec): 'ids' | 'text' | 'fileReferences' {
  return flag.listValues ?? (flag.folderPath ? 'text' : 'ids')
}

/** Whether `value`, read as `listValues`, is a comma-joined run of entries. */
function splitsOnCommas(value: string, listValues: ReturnType<typeof listValuesOf>): boolean {
  if (!value.includes(',')) return false
  if (listValues === 'fileReferences') return !value.includes('/')
  return listValues === 'ids'
}

/**
 * The entries one list value carries under its flag's {@link FlagSpec.listValues}: a JSON array's
 * strings, a comma-joined run, or the value itself.
 */
function listEntries(
  value: string,
  flagName: string,
  listValues: ReturnType<typeof listValuesOf>
): string[] {
  const entries = value.startsWith('[')
    ? jsonStringArray(value)
    : splitsOnCommas(value, listValues)
      ? value.split(',')
      : undefined
  if (!entries) {
    if (value.startsWith('[') && listValues !== 'text') {
      throw new SimApiError(`--${flagName} must be a JSON array of strings: ${value}`, 0)
    }
    return [value]
  }
  const trimmed = entries.map((entry) => entry.trim())
  if (trimmed.length === 0 || trimmed.some((entry) => !entry)) {
    throw new SimApiError(`--${flagName} values cannot be empty: ${value}`, 0)
  }
  return trimmed
}

function jsonStringArray(value: string): string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

/** A manifest line that carries no value: blank, or a `#` comment. */
function isManifestNoise(line: string): boolean {
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('#')
}

/**
 * A list flag's values as entries: argv and `@path` values ({@link readListValues}), each read
 * under the flag's {@link FlagSpec.listValues}. The one parser every list goes through, a
 * wrapper that reads a list before the request is built (`workflows runs get --select-output`)
 * included.
 */
export async function readListFlag(
  raw: unknown,
  flag: FlagSpec,
  flagName: string
): Promise<string[]> {
  const listValues = listValuesOf(flag)
  return (await readListValues(raw, flagName, flag.manifest === true)).flatMap((value) =>
    listEntries(value, flagName, listValues)
  )
}

/**
 * Reads a primitive list from argv or a newline-delimited file. A `manifest`
 * list drops blank and `#` comment lines read from a file, so a requirements
 * file can be passed as it is on disk.
 */
async function readListValues(raw: unknown, flagName: string, manifest = false): Promise<string[]> {
  const arguments_ = Array.isArray(raw) ? raw : [raw]
  const values: string[] = []
  for (const argument of arguments_) {
    if (typeof argument !== 'string') {
      throw new SimApiError(`--${flagName} values must be strings`, 0)
    }

    if (!argument.startsWith('@')) {
      values.push(argument)
      continue
    }

    const source = await readArgumentSource(argument, flagName)
    const lines = source.text.split(/\r?\n/)
    if (lines.at(-1) === '') lines.pop()
    const kept = manifest ? lines.filter((line) => !isManifestNoise(line)) : lines
    if (kept.length === 0) {
      throw new SimApiError(`--${flagName}${source.from} contains no values`, 0)
    }

    values.push(
      ...kept.map((line, index) => {
        const value = line.trim()
        if (!value) {
          throw new SimApiError(
            `--${flagName}${source.from} has an empty value on line ${index + 1}`,
            0
          )
        }
        return value
      })
    )
  }

  return values.map((value) => {
    const trimmed = value.trim()
    if (!trimmed) throw new SimApiError(`--${flagName} values cannot be empty`, 0)
    return trimmed
  })
}

/** A percent-escape the caller has already applied, well-formed enough to decode. */
const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/

/** What `encodeURIComponent` leaves raw and the server's canonical encoder does not. */
const SUB_DELIMITERS = /[!'()*]/g

/**
 * Encodes one segment exactly as `encodeFolderPathSegment` does server-side.
 *
 * The route does not merely decode a path, it re-encodes each segment and
 * demands the result match byte for byte, so "close enough" is rejected outright
 * with `Path must be a canonical folder path`. `encodeURIComponent` alone leaves
 * `!'()*` raw — common in real folder names (`Q1 (draft)`, `Sam's stuff`) — and
 * spells a lone `.` or `..` as itself, which the server refuses to let address a
 * folder actually named that.
 */
function encodeFolderPathSegment(name: string): string {
  if (name === '.') return '%2E'
  if (name === '..') return '%2E%2E'
  return encodeURIComponent(name).replace(
    SUB_DELIMITERS,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

/**
 * Rewrites one folder path into the API's canonical wire form.
 *
 * The wire form encodes each segment, so `/Folder 1` in the app is
 * `/Folder%201` to the API — and typing the name you can see was rejected with
 * a message that never said the word encoding. Splitting on `/` first is what
 * keeps the separators: `encodeURIComponent` over the whole path would turn
 * every one of them into `%2F` and address a single top-level folder whose name
 * contains slashes.
 *
 * Decoding each segment before encoding it is what makes this idempotent, and
 * it has to be: the encoded spelling is what the CLI prints today, what the
 * README shows, and therefore what people will paste back. `/Folder 1` and
 * `/Folder%201` must reach the same folder, and `%2520` is the failure to
 * avoid. The limit of that rule is a folder whose name really contains a `%`
 * followed by two hex digits — `100%20off` reads as `100 off`. A stray `%` is
 * safe, because it fails to decode and is encoded literally, and the ambiguous
 * name can always be typed in its encoded form (`100%2520off`).
 */
export function encodeFolderPath(value: string): string {
  return value
    .split('/')
    .map((segment) => {
      if (!PERCENT_ESCAPE.test(segment)) return encodeFolderPathSegment(segment)
      try {
        return encodeFolderPathSegment(decodeURIComponent(segment))
      } catch {
        return encodeFolderPathSegment(segment)
      }
    })
    .join('/')
}

/**
 * A fractional part `Number` cannot keep.
 *
 * Above 2^52 a double's spacing is 1, so `Number('4503599627370496.5')` is an
 * integer — `Number.isInteger` passes and the API receives a value the caller
 * did not type. Read the text as well as the parsed number so the refusal
 * covers the range where the parse itself loses the fraction. Digits that are
 * all zero are not a fraction, so `1.0` stays a whole number.
 */
const FRACTIONAL_DIGITS = /\.\d*[1-9]/

/**
 * Points at `@` when a value that failed to parse looks like a filename.
 *
 * `--workflow export.json` is the natural first guess, and "must be valid JSON"
 * alone gives no clue that passing a file is even supported.
 */
function pathHint(raw: string): string {
  if (raw.startsWith('@') || /^\s*[[{"\-\d]|^\s*(true|false|null)/.test(raw)) return ''
  return !embedStore.getStore() && existsSync(raw)
    ? `. ${raw} is a file — pass it as @${raw}`
    : '. To read a file, pass @path (or @- for stdin)'
}

/**
 * Turns the string argv provides into the value the contract expects.
 *
 * Every failure names the flag rather than the field, because the flag is what
 * the caller typed — and every one of these is caught before any request is
 * made, so a typo costs nothing.
 */
export async function coerce(
  raw: unknown,
  field: FieldSpec,
  flag: FlagSpec,
  flagName: string
): Promise<unknown> {
  if (raw === undefined) return undefined

  /**
   * A repeated flag. `list` says the CLI accepts several values; the *wire*
   * encoding follows the field's own kind, because the two are not the same
   * question:
   *
   * - `string` — the route splits on commas (`workflowIds`, `folderPaths`,
   *   `triggers`), so the values are joined.
   * - anything else — the wire genuinely wants an array (`rowIds`,
   *   `selectedOutputs`) or a string-or-array union whose array branch is the
   *   right one (`knowledgeBaseIds`). Joining those produced a single bogus id
   *   or failed validation outright.
   */
  if (flag.list) {
    const listed = await readListFlag(raw, flag, flagName)
    const values = flag.folderPath ? listed.map(encodeFolderPath) : listed
    // Encoding first is also what keeps the comma-joined form unambiguous: a
    // folder name containing a comma leaves here as `%2C`, so the route's split
    // cannot cut one path in half.
    return field.kind === 'string' ? values.join(',') : values
  }

  if (flag.rowCap) return coerceRowCap(raw, flagName)

  if (flag.textSource && typeof raw === 'string') {
    if (flag.nullable && raw.trim() === 'null') return null
    return (await readArgumentSource(raw, flagName)).text
  }

  if (takesJson(field, flag)) {
    if (typeof raw !== 'string') return raw
    const source = await readArgumentSource(raw, flagName)
    try {
      return JSON.parse(source.text)
    } catch (error) {
      throw new SimApiError(
        `--${flagName} must be valid JSON${source.from}: ${(error as Error).message}${pathHint(raw)}`,
        0
      )
    }
  }

  if (NUMERIC_KINDS.has(field.kind)) {
    if (field.nullable && (raw === null || (typeof raw === 'string' && raw.trim() === 'null')))
      return null
    const keyword = field.keywords?.find((word) => word === String(raw).trim())
    if (keyword !== undefined) return keyword
    const value = Number(raw)
    if (Number.isNaN(value)) {
      const words = field.keywords?.map((word) => ` or ${word}`).join('') ?? ''
      throw new SimApiError(`--${flagName} must be a number${words}`, 0)
    }
    if (!Number.isFinite(value)) throw new SimApiError(`--${flagName} must be a finite number`, 0)
    /**
     * An `integer` field said so in the contract, and every other constraint on
     * one is already refused here by hand. Leaving integrality to the server
     * answered `--max-bytes 5.5` with `Invalid input: expected int, received
     * number` and `--max-bytes 999999999999999999999` with `Too big: expected
     * int to be <=9007199254740991` — library wording naming neither the flag
     * nor anything the caller typed, on the one flag whose blank, zero and
     * non-numeric cases all had a sentence written for them.
     */
    if (
      field.kind === 'integer' &&
      (!Number.isInteger(value) || FRACTIONAL_DIGITS.test(String(raw)))
    ) {
      throw new SimApiError(`--${flagName} must be a whole number`, 0)
    }
    if (field.kind === 'integer' && !Number.isSafeInteger(value)) {
      throw new SimApiError(
        `--${flagName} is outside the whole-number range the API accepts (±${Number.MAX_SAFE_INTEGER})`,
        0
      )
    }
    return value
  }

  if (field.kind === 'boolean' || flag.boolean) return raw === true || raw === 'true'

  if (flag.nullable && typeof raw === 'string' && raw.trim() === 'null') return null

  const choices = flag.choices ?? field.values
  if (choices && !choices.includes(String(raw))) {
    throw new SimApiError(`--${flagName} must be one of: ${choices.join(', ')}`, 0)
  }

  if (flag.folderPath && typeof raw === 'string') return encodeFolderPath(raw)

  return raw
}

/**
 * The workspace precondition as stated when the profile is not at hand.
 *
 * `executeOperation` resolves the workspace through `SimClient.requireWorkspace`
 * first, which names the profile and checks the API key, so this is a defensive
 * floor rather than the wording a caller sees.
 */
const NO_WORKSPACE_FALLBACK =
  'No workspace set. Pass -w <workspaceId>, set SIM_WORKSPACE, or run: sim configure --set-workspace <id>'

export interface BuiltRequest {
  /** The values filling the operation's `[param]` path segments, encoded when routed. */
  params: Record<string, string>
  query: Record<string, QueryValue>
  body: Record<string, unknown> | undefined
  /** Contract-declared request headers, absent when the operation declares none. */
  headers?: Record<string, string>
}

/**
 * A query string can only carry scalars. Every v2 query field is one today, but
 * a structured field could be added — serializing it here keeps that a working
 * request rather than `[object Object]`.
 */
function asQueryValue(value: unknown): QueryValue {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object') return JSON.stringify(value)
  return value as QueryValue
}

/**
 * Assembles one operation's HTTP request from positional args, parsed flags,
 * and the profile's workspace.
 *
 * Primary path params come from positional arguments in declared order. A
 * contextual path param can instead come from a named option declared by the
 * CLI contract. Every other field is looked up by its flag name in the slot the
 * API contract declares it in, so a field that moved from query to body moves
 * here on the next regeneration.
 */
function boundedRequest(request: BuiltRequest): BuiltRequest {
  if (
    request.body &&
    Buffer.byteLength(JSON.stringify(request.body), 'utf8') > MAX_JSON_ARGUMENT_BYTES
  )
    throw new SimApiError('Aggregate JSON request body exceeds 10 MiB', 0)
  return request
}

export async function buildRequest(
  operation: V2OperationName,
  positional: string[],
  flags: Record<string, unknown>,
  workspaceId: string | null
): Promise<BuiltRequest> {
  const commandSpec: CommandSpec = CLI_CONTRACT[operation] ?? {}
  const spec: OperationSpec = V2_OPERATIONS[operation]

  const params: Record<string, string> = {}
  let positionalIndex = 0
  for (const param of spec.pathParams) {
    const pathFlag = commandSpec.pathFlags?.[param]
    const profileWorkspacePath = isProfileWorkspacePath(commandSpec, param)
    const flagName = pathFlagNameFor(commandSpec, param)
    const argumentName = commandSpec.pathArgumentNames?.[param] ?? param
    const value = profileWorkspacePath
      ? workspaceId
      : pathFlag
        ? flags[camel(flagName)]
        : positional[positionalIndex++]
    if (value === undefined || value === null) {
      if (profileWorkspacePath) {
        throw new SimApiError(NO_WORKSPACE_FALLBACK, 0)
      }
      throw new SimApiError(pathFlag ? `--${flagName} is required` : `Missing <${argumentName}>`, 0)
    }
    if (typeof value !== 'string' || value.length === 0) {
      throw new SimApiError(
        pathFlag ? `--${flagName} cannot be empty` : `<${argumentName}> cannot be empty`,
        0
      )
    }
    params[param] = value
  }

  const query: Record<string, QueryValue> = {}
  const body: Record<string, unknown> = {}
  const headers: Record<string, string> = {}

  /**
   * On a paginating operation `limit` is the walk size rather than a filter,
   * and the pager reads it from the flags itself — including refusing a blank
   * one, in wording that says what `0` means there. Left to it, so the caller
   * gets that message instead of the generic refusal below.
   */
  const paginatedLimit = cursorSlot(spec) !== null
  let bodyFields = spec.body
  if (spec.bodyDiscriminator) {
    const { field, variants } = spec.bodyDiscriminator
    const flagName = flagNameFor(operation, field)
    const descriptor = spec.body?.[field]
    if (!descriptor) throw new Error(`Missing body discriminator field: ${field}`)
    const flag = flagSpecFor(operation, field)
    const value = await coerce(
      flags[camel(flagName)] ?? flag.requestDefault ?? descriptor.default,
      descriptor,
      flag,
      flagName
    )
    if (value === undefined) throw new SimApiError(`--${flagName} is required`, 0)
    if (typeof value !== 'string' || !Object.hasOwn(variants, value))
      throw new SimApiError(`--${flagName} must be one of: ${Object.keys(variants).join(', ')}`, 0)
    bodyFields = variants[value]
    for (const candidate of Object.keys(spec.body ?? {})) {
      const candidateFlag = flagNameFor(operation, candidate)
      if (!Object.hasOwn(bodyFields, candidate) && flags[camel(candidateFlag)] !== undefined)
        throw new SimApiError(
          `--${candidateFlag} is not available when --${flagName} is ${value}`,
          0
        )
    }
  }

  for (const slot of ['query', 'body', 'headers'] as const) {
    for (const [field, descriptor] of Object.entries(
      (slot === 'body' ? bodyFields : spec[slot]) ?? {}
    )) {
      const flag = flagSpecFor(operation, field)
      if (flag.omit) continue

      const flagName = flagNameFor(operation, field)
      // Commander stores `--min-duration-ms` as `minDurationMs`; reading by the
      // flag's own name silently finds nothing.
      const omitProfileWorkspace = commandSpec.allWorkspaces && flags.allWorkspaces === true
      const provided =
        field === PROFILE_INJECTED_FIELD
          ? omitProfileWorkspace
            ? undefined
            : workspaceId
          : flags[camel(flagName)]
      // A contract default only applies to what the caller left unsaid, so
      // typing the flag — including typing the server's own default back — still
      // decides. It is validated like any other value, enum choices included.
      const raw =
        provided ??
        (embedStore.getStore() ? flag.embeddedRequestDefault : undefined) ??
        flag.requestDefault

      /**
       * A blank filter is a mistake, and every v2 JSON route says so
       * (`rejectBlankQueryValues`). The CLI never let one reach the wire: the
       * URL builder skips an empty value, so `logs list --status ""` searched
       * everything and answered `0`, a wider result set presented as an answer.
       * Refused here, before the request, the way an empty list entry and an
       * empty path parameter already are.
       *
       * Read from what the caller typed rather than from the coerced value,
       * because coercion erases the blank on a numeric field: `Number('')` is
       * `0`, so `--max-cost ""` reached the wire as a real "costing at most
       * nothing" filter that a check on the coerced value cannot see. An
       * explicit `--max-cost 0` is a value the caller chose and is still sent.
       *
       * That erasure is what a numeric *body* field suffers too, so the rule is
       * the whole query slot plus every numeric field wherever it sits: `tables
       * rows batch-delete --limit ""` sent `"limit":0`, a cap the caller never
       * typed. The slot alone is not the distinction — a blank is meaningful
       * only where it can survive as itself, which is a body *string*, where it
       * clears a description.
       *
       * Blank is `trim()`-empty rather than exactly empty, matching both the
       * route — `blankQueryValueValidationError` reads `?status=%20` as blank —
       * and the list flag beside it, which trims each entry before refusing it.
       * A quoted space is invisible in a shell and read as every blank the
       * empty string did: `--max-cost " "` as `0`, `--deployed-only " "` as an
       * explicit `false`, `--status " "` as a `%20` the server answers `400`.
       */
      if (
        (slot === 'query' || NUMERIC_KINDS.has(descriptor.kind)) &&
        typeof raw === 'string' &&
        raw.trim() === '' &&
        !(field === 'limit' && paginatedLimit)
      ) {
        throw new SimApiError(`--${flagName} cannot be empty`, 0)
      }

      const value = await coerce(raw ?? undefined, descriptor, flag, flagName)

      const misshapen = shapeRefusal(descriptor, flag, flagName, field, value)
      if (misshapen) throw new SimApiError(misshapen, 0)

      /**
       * A non-paginated `limit` is a row cap the route bounds at `1`, which is
       * what `--help` already tells the caller ("note 0 is not accepted") — so
       * `--limit 0`, `-1` and `1.5` were shipping a round trip to be told
       * something the CLI had documented. The ceiling stays with the server:
       * it is per-route policy, and nothing in the terminal states it.
       */
      if (
        field === 'limit' &&
        !paginatedLimit &&
        NUMERIC_KINDS.has(descriptor.kind) &&
        typeof value === 'number' &&
        value < 1
      ) {
        throw new SimApiError(`--${flagName} must be 1 or more`, 0)
      }

      if (value === undefined) {
        if (descriptor.required) {
          throw new SimApiError(
            field === PROFILE_INJECTED_FIELD ? NO_WORKSPACE_FALLBACK : `--${flagName} is required`,
            0
          )
        }
        // Omitted rather than sent as null: the server applies its own default,
        // and sending an explicit undefined would override it with nothing.
        continue
      }

      if (slot === 'query') query[field] = asQueryValue(value)
      // A header is a wire string: the contracts declare only string headers,
      // and anything else would reach `fetch` as `[object Object]`.
      else if (slot === 'headers') headers[field] = String(value)
      else body[field] = value
    }
  }

  /**
   * Left off entirely when the operation declared none, so a request without
   * contract headers is byte-for-byte the request it was before.
   */
  const headerSlot = Object.keys(headers).length > 0 ? { headers } : {}

  // A union body comes in whole through `--body`, merged over the fields the
  // branches share. Replacing outright dropped the profile's `workspaceId`,
  // which both branches require, so every insert came back as invalid input.
  // The caller's JSON still wins on any key it sets.
  if (spec.opaqueBody) {
    if (commandSpec.bodyVariants) {
      const provided = commandSpec.bodyVariants.filter(
        (variant) => flags[camel(variant.name)] !== undefined
      )
      const names = commandSpec.bodyVariants.map((variant) => `--${variant.name}`).join(' or ')
      if (provided.length !== 1) {
        throw new SimApiError(`Pass exactly one of ${names}`, 0)
      }

      const variant = provided[0]
      const raw = flags[camel(variant.name)]
      if (typeof raw !== 'string') throw new SimApiError(`--${variant.name} is required`, 0)
      const parsed = await coerce(raw, { kind: variant.kind }, { json: true }, variant.name)
      if (jsonShape(parsed) !== variant.kind) {
        throw new SimApiError(bodyVariantShapeError(variant, parsed, commandSpec.bodyVariants), 0)
      }
      return boundedRequest({
        params,
        query,
        body: { ...body, [variant.property]: parsed },
        ...headerSlot,
      })
    }

    const raw = flags.body
    if (typeof raw !== 'string') throw new SimApiError('--body is required', 0)
    const parsed = await coerce(raw, { kind: 'object' }, { json: true }, 'body')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SimApiError('--body must be a JSON object', 0)
    }
    return boundedRequest({
      params,
      query,
      body: { ...body, ...(parsed as Record<string, unknown>) },
      ...headerSlot,
    })
  }

  return boundedRequest({
    params,
    query,
    /**
     * A declared JSON body is still an object when all of its fields are optional.
     * Sending no bytes makes the server reject before field defaults can apply.
     */
    body: spec.body ? body : undefined,
    ...headerSlot,
  })
}
