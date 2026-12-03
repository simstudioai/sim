import { compareStrings, escapeRegExp } from '@sim/utils/string'
import { collectStringLeaves } from '@sim/utils/workflow-references'
import {
  type BlockKey,
  type CanonicalBlock,
  type CompileResult,
  codeFileLanguage,
  codeFileRefs,
  didYouMean,
  encodeAnchor,
  fromCodeFile,
  LineIndex,
  referencedHeads,
  type SourceSpan,
  type StoredEdgeRef,
} from '@sim/workflow-code'
import { SOURCE_ENTRY_FILE } from '@sim/workflow-code/limits'
import { normalizeWorkflowBlockName } from '@sim/workflow-types/workflow'
import type { Command } from 'commander'
import { printLine } from '#sim-cli/output/io'
import { isMachineFormat } from '../../config/index'
import { actingProfileFrom } from '../../context'
import { CliUsageError } from './local-errors'
import { printProtocolResult } from './result'
import { compileWorkflowDir } from './source-check'
import { assertSourceDirKind, sourceRelativePath } from './source-dir'
import { lookupCatalog } from './workflow-source-params'

/** The most blocks one find prints, so a broad match stays readable. */
const MAX_FOUND = 20

/** A function file this short is printed with its block; a longer one is only named. */
const MAX_CODE_LINES = 30

const FIND_HELP = `
Prints each block the names match, read from the directory alone (no request is made): its
declaration in workflow.ts with line numbers, its function file (its text too, up to
${MAX_CODE_LINES} lines), the wiring statements of its incoming and outgoing edges, and every block
that reads its outputs (a param, a branch, or a function file's $ref), each as file:line. Each
<block> is a block name (Security Score), its key (securityscore) or its identifier
(securityScore); with no exact match, every block whose name contains it is printed (at most
${MAX_FOUND} in all). Name every block a change touches in one call (find 'Refunds Score'
'Security Fetch Policy'). Run it from a workflow source directory, or pass --dir. When the source
does not compile, readers are left out (JSON output carries compiles: false).

Exit codes: 0 printed; 1 a name matches no block (the blocks the other names match are printed
first, and the closest name is suggested), or the directory is not a workflow source directory.`

interface Located {
  file: string
  line: number
}

interface FoundEdge extends Located {
  block: string
  port: StoredEdgeRef['port']
  statement: string
}

interface Reader extends Located {
  block: string
  field: string
}

interface FoundBlock extends Located {
  name: string
  key: BlockKey
  ident: string
  type: string | null
  endLine: number
  /** The declaration's lines as written, so a machine reader needs no second read of the file. */
  declaration: string
  codeFile: string | null
  /** The function file's text when it has at most {@link MAX_CODE_LINES} lines. */
  codeText: string | null
  incoming: FoundEdge[]
  outgoing: FoundEdge[]
  readers: Reader[]
}

const byLine = (a: Located, b: Located) => compareStrings(a.file, b.file) || a.line - b.line

/** A compiled source directory, each file's lines indexed once, with the lookups find needs. */
class SourceIndex {
  private readonly indexes = new Map<string, LineIndex>()

  constructor(
    readonly compiled: CompileResult,
    private readonly files: Readonly<Record<string, string>>
  ) {}

  keys(): BlockKey[] {
    return Object.keys(this.compiled.hints.blocks)
  }

  nameOf(key: BlockKey): string {
    return this.compiled.workflow?.blocks[key]?.name ?? key
  }

  identOf(key: BlockKey): string {
    return this.compiled.hints.blocks[key]?.ident ?? key
  }

  codeFileOf(key: BlockKey): string | null {
    const path = this.compiled.hints.blocks[key]?.codeFile
    return path ? sourceRelativePath(path) : null
  }

  span(anchor: Parameters<typeof encodeAnchor>[0]) {
    return this.compiled.spans[encodeAnchor(anchor)]
  }

  /** The line index of `file` (split as compile counts lines), or `null` when it is not read. */
  linesOf(file: string): LineIndex | null {
    const text = this.files[file]
    if (text === undefined) return null
    let index = this.indexes.get(file)
    if (!index) {
      index = new LineIndex(text)
      this.indexes.set(file, index)
    }
    return index
  }
}

/** Every string a block's params, branches and subflow config hold, by the field that holds it. */
function blockFields(block: CanonicalBlock): Array<{ field: string; texts: string[] }> {
  const fields: Array<{ field: string; value: unknown }> = Object.entries(block.params).map(
    ([id, param]) => ({ field: id, value: param.kind === 'value' ? param.value : param.tools })
  )
  for (const row of block.branches?.rows ?? []) fields.push({ field: row.key, value: row.value })
  if (block.subflow) fields.push({ field: block.subflow.kind, value: block.subflow })
  return fields.map(({ field, value }) => {
    const texts: string[] = []
    collectStringLeaves(value, texts)
    return { field, texts }
  })
}

/**
 * Every block's readers, by the key they read, from one pass over the workflow: a function file
 * by the lines its `$ref` names the block on, any other field by its span.
 */
function readersByKey(index: SourceIndex): Map<BlockKey, Reader[]> {
  const readers = new Map<BlockKey, Reader[]>()
  const seen = new Set<string>()
  const add = (key: BlockKey, reader: Reader) => {
    const id = JSON.stringify([key, reader.file, reader.line, reader.block, reader.field])
    if (seen.has(id)) return
    seen.add(id)
    const list = readers.get(key)
    if (list) list.push(reader)
    else readers.set(key, [reader])
  }
  for (const [readerKey, block] of Object.entries(index.compiled.workflow?.blocks ?? {})) {
    const codeFile = index.codeFileOf(readerKey)
    const codeLines = codeFile ? index.linesOf(codeFile) : null
    for (const { field, texts } of blockFields(block)) {
      const heads = new Set(texts.flatMap(referencedHeads))
      heads.delete(readerKey)
      if (heads.size === 0) continue
      if (field === 'code' && codeFile && codeLines) {
        const parsed = fromCodeFile(codeLines.text, codeFileLanguage(codeFile) ?? 'javascript')
        for (const ref of codeFileRefs(parsed.ok ? parsed.refs : [], codeLines.text)) {
          const [head] = ref.kind === 'ref' ? ref.segments : []
          if (head?.kind !== 'name' || !heads.has(head.name)) continue
          const { line } = codeLines.position(ref.start)
          add(head.name, { block: block.name, field, file: codeFile, line })
        }
        continue
      }
      const at =
        index.span({ kind: 'param', block: readerKey, param: field }) ??
        index.span({ kind: 'block', block: readerKey })
      const lines = at ? (index.linesOf(at.file)?.lines ?? []) : []
      for (const head of heads) {
        // The line of the field that names the block (`quote.data`, `...quote`, `<quote.data>`,
        // `<quote[0]>`), not the field's first line: a long field or block spans many. A
        // property access (`metadata.quote`) names something else.
        const reads = new RegExp(
          `(?<![\\w$])(?<!(?<!\\.\\.)\\.)(?:${escapeRegExp(index.identOf(head))}\\b|<${escapeRegExp(head)}[.>[])`
        )
        let line = at?.line ?? 0
        for (let candidate = line; at && candidate <= at.endLine; candidate += 1) {
          if (reads.test(lines[candidate - 1] ?? '')) {
            line = candidate
            break
          }
        }
        add(head, { block: block.name, field, file: at?.file ?? SOURCE_ENTRY_FILE, line })
      }
    }
  }
  return readers
}

interface BlockMatch {
  query: string
  keys: BlockKey[]
  exact: boolean
}

/**
 * The blocks `query` names: an exact key, identifier or name first, else every block whose name
 * contains the query.
 */
function matchBlocks(index: SourceIndex, query: string): BlockMatch {
  const normalized = normalizeWorkflowBlockName(query)
  const exact = index.keys().filter((key) => key === normalized || index.identOf(key) === query)
  if (exact.length > 0) return { query, keys: exact, exact: true }
  const needle = query.toLowerCase()
  const keys = index
    .keys()
    .filter((key) => key.includes(normalized) || index.nameOf(key).toLowerCase().includes(needle))
  return { query, keys, exact: false }
}

/**
 * The refusal for a query no block matches, naming the closest block, and saying so when the
 * source does not compile (a parse failure names no blocks at all).
 */
function unknownBlock(index: SourceIndex, query: string): CliUsageError {
  const names = index
    .keys()
    .map((key) => index.nameOf(key))
    .sort(compareStrings)
  const hint = didYouMean(query, names) ?? `It has ${names.length} blocks.`
  const compileNote =
    index.compiled.workflow === null
      ? ' The source does not compile: run `sim workflows source check`.'
      : ''
  return new CliUsageError(`No block is named ${query}. ${hint}${compileNote}`, {
    code: 'BLOCK_UNKNOWN',
  })
}

/**
 * A wiring statement's text on one line, so a fan-out the printer wrapped reads whole. Only the
 * line breaks are rewritten, so a raw handle's text is printed as written.
 */
function statementText(index: SourceIndex, span: SourceSpan): string {
  const lines = index.linesOf(span.file)?.lines.slice(span.line - 1, span.endLine) ?? []
  return lines
    .map((line) => line.trim())
    .reduce((joined, line) => {
      if (joined === '') return line
      if (line.startsWith(')')) return `${joined.replace(/,$/, '')}${line}`
      return joined.endsWith('(') ? `${joined}${line}` : `${joined} ${line}`
    }, '')
}

/** A function file's text when it is short enough to print beside its block, else `null`. */
function shortCodeText(index: SourceIndex, codeFile: string | null): string | null {
  const lines = codeFile ? index.linesOf(codeFile) : null
  if (!lines) return null
  const count = lines.lines.length - (lines.lines.at(-1) === '' ? 1 : 0)
  return count > MAX_CODE_LINES ? null : lines.text
}

function describeBlock(
  index: SourceIndex,
  readers: ReadonlyMap<BlockKey, Reader[]>,
  key: BlockKey
): FoundBlock {
  const span = index.span({ kind: 'block', block: key })
  const { edges, edgeSpans } = index.compiled
  const edge = (at: number, other: BlockKey): FoundEdge => {
    const ref = edges[at]
    const written = edgeSpans[at]
    return {
      block: index.nameOf(other),
      port: ref.port,
      file: written?.file ?? SOURCE_ENTRY_FILE,
      line: written?.line ?? span?.line ?? 0,
      statement: written ? statementText(index, written) : '',
    }
  }
  const codeFile = index.codeFileOf(key)
  const ends = (side: 'from' | 'to', other: 'from' | 'to') =>
    edges.flatMap((ref, at) => (ref[side] === key ? [edge(at, ref[other])] : [])).sort(byLine)
  return {
    name: index.nameOf(key),
    key,
    ident: index.identOf(key),
    type: index.compiled.workflow?.blocks[key]?.type ?? null,
    file: span?.file ?? SOURCE_ENTRY_FILE,
    line: span?.line ?? 0,
    endLine: span?.endLine ?? 0,
    declaration: span
      ? (index
          .linesOf(span.file)
          ?.lines.slice(span.line - 1, span.endLine)
          .join('\n') ?? '')
      : '',
    codeFile,
    codeText: shortCodeText(index, codeFile),
    incoming: ends('to', 'from'),
    outgoing: ends('from', 'to'),
    readers: [...(readers.get(key) ?? [])].sort(byLine),
  }
}

/** `lines` numbered from `first`, the numbers padded to one width. */
function printNumbered(lines: readonly string[], first: number, indent: string): void {
  const width = String(first + lines.length - 1).length
  lines.forEach((text, at) => printLine(`${indent}${String(first + at).padStart(width)}  ${text}`))
}

function printFound(found: FoundBlock, compiles: boolean): void {
  const kind = found.type ? `${found.type}, ` : ''
  printLine(`${found.name} (${kind}key ${found.key}, ${found.ident})`)
  if (found.declaration !== '') printNumbered(found.declaration.split('\n'), found.line, '')
  if (found.codeFile) printLine(`code: ${found.codeFile}`)
  if (found.codeText !== null) printNumbered(found.codeText.replace(/\n$/, '').split('\n'), 1, '  ')
  const section = (label: string, rows: string[]) => {
    printLine(rows.length === 0 ? `${label}: none` : `${label}:`)
    for (const row of rows) printLine(`  ${row}`)
  }
  const edgeRow = (edge: FoundEdge) => `${edge.file}:${edge.line}  ${edge.statement}`
  section('in', found.incoming.map(edgeRow))
  section('out', found.outgoing.map(edgeRow))
  if (!compiles) {
    printLine('read by: unknown (the source does not compile)')
    return
  }
  section(
    'read by',
    found.readers.map(
      (reader) => `${reader.file}:${reader.line}  ${reader.block} (${reader.field})`
    )
  )
}

/**
 * `sim workflows source find <block...> [--dir <dir>]`: each named block's code, function file,
 * edges and readers with their lines, from the directory alone, so locating the blocks a change
 * touches in a long workflow is one command instead of rounds of search. A name that matches no
 * block is refused after the blocks the other names match are printed.
 */
export function attachWorkflowSourceFind(source: Command): void {
  source
    .command('find')
    .argument(
      '<block...>',
      'Block names, keys or identifiers; a part of a name matches every block'
    )
    .option('--dir <dir>', 'Workflow source directory to read', '.')
    .description("Print blocks' declarations, edges and readers with line numbers (offline)")
    .addHelpText('after', FIND_HELP)
    .action(async (queries: string[], options: { dir: string }, command: Command) => {
      const profile = actingProfileFrom(command)
      await assertSourceDirKind(options.dir, 'workflow', 'find')
      const catalog = await lookupCatalog(options.dir, profile)
      const { compiled, files } = await compileWorkflowDir(options.dir, catalog)
      if (queries.some((query) => normalizeWorkflowBlockName(query) === '')) {
        throw new CliUsageError('Name a block.', { code: 'BLOCK_UNKNOWN' })
      }
      const index = new SourceIndex(compiled, files)
      const matched = queries.map((query) => matchBlocks(index, query))
      // Exactly named blocks go first, so a broad part of a name cannot push them past the cap.
      const ranked = [
        ...matched.filter((match) => match.exact),
        ...matched.filter((match) => !match.exact),
      ]
      const keys = [...new Set(ranked.flatMap((match) => match.keys))]
      const unknown = matched.find((match) => match.keys.length === 0)
      if (keys.length === 0 && unknown) throw unknownBlock(index, unknown.query)
      const readers = readersByKey(index)
      const found = keys
        .slice(0, MAX_FOUND)
        .map((key) => describeBlock(index, readers, key))
        .sort(byLine)
      const more = keys.length - found.length
      if (isMachineFormat(profile.output)) {
        printProtocolResult(profile.output, {
          blocks: found,
          compiles: compiled.workflow !== null,
          ...(more > 0 ? { more } : {}),
        })
      } else {
        if (compiled.workflow === null) {
          printLine('The source has compile errors, so readers are left out: run `source check`.')
        }
        found.forEach((block, position) => {
          if (position > 0) printLine('')
          printFound(block, compiled.workflow !== null)
        })
        if (more > 0) printLine(`\n${more} more blocks match; name one exactly to print it.`)
      }
      if (unknown) throw unknownBlock(index, unknown.query)
    })
}
