import { z } from 'zod'
import { GleanUnreadableError } from '@/lib/glean/errors'
import { decodeToon, ToonDecodeError } from '@/lib/glean/toon'

export interface GleanSearchResult {
  title: string
  /** Glean gave no title, so `title` is a stand-in. */
  untitled?: true
  link: string
  /** Glean's own type in lower case, such as `scribe` or `paper`. */
  type?: string
  /** A display name, so never proof of who owns the item. */
  owner?: string
  createdAt?: Date
  updatedAt: Date
  /** The start of the item's text. */
  snippet: string
}

export interface GleanSearchPage {
  results: GleanSearchResult[]
  /** Where the rest is; absent when this is the end. */
  cursor?: string
  /** Sources Glean could not search, so their items are missing from the results. */
  failedSources: string[]
}

const HEADER = /^# Search Results \((\d+) found(, more available)?\)$/m
const NEXT_CURSOR = /^_More results available\. Call again with cursor="([^"]+)"/m
/** Without the `m` flag, for which U+2028 inside a document would start a line too. */
const RULE = /(?:^|\n)---(?=\n|$)/
const RESULT_HEADING = /^## (\d+)\.(?: (.*))?$/s
const FAILED_SOURCES = /^federatedSearchErrors\b/m
const failedSourcesSchema = z.object({
  federatedSearchErrors: z.array(z.object({ datasource: z.string() })),
})

function refuse(field: string): never {
  throw new GleanUnreadableError('unexpected_shape', `search: ${field}`)
}

/** A footer that says sources failed has to say which, or the listing cannot be trusted. */
function failedSourcesIn(footer: string): string[] {
  if (!FAILED_SOURCES.test(footer)) return []
  try {
    const { federatedSearchErrors } = failedSourcesSchema.parse(decodeToon(footer))
    return federatedSearchErrors.map(({ datasource }) => datasource)
  } catch (error) {
    if (error instanceof ToonDecodeError || error instanceof z.ZodError) refuse('failed sources')
    throw error
  }
}

function dateIn(line: string, label: string): Date | undefined {
  const value = new RegExp(`\\*\\*${label}:\\*\\* (\\S+)`).exec(line)?.[1]
  if (value === undefined) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? refuse(label.toLowerCase()) : date
}

function parseResult(title: string, lines: string[]): GleanSearchResult {
  const snippetStart = lines.findIndex((line) => line.startsWith('>'))
  const fields = snippetStart === -1 ? lines : lines.slice(0, snippetStart)
  const facts = fields.find((line) => line.startsWith('**Source:**')) ?? ''
  const link = fields.find((line) => line.startsWith('**Link:** '))?.slice('**Link:** '.length)
  const createdAt = dateIn(facts, 'Created')
  return {
    ...(title.trim() ? { title: title.trim() } : { title: 'Untitled', untitled: true }),
    link: link?.trim() || refuse('link'),
    type: fields
      .find((line) => line.startsWith('- type:'))
      ?.slice('- type:'.length)
      .toLowerCase(),
    owner: /\*\*Owner:\*\* (.+?)(?: • \*\*|$)/.exec(facts)?.[1],
    createdAt,
    updatedAt: dateIn(facts, 'Updated') ?? createdAt ?? refuse('updated'),
    snippet: lines
      .filter((line) => line.startsWith('>'))
      .map((line) => line.replace(/^> ?/, ''))
      .join('\n'),
  }
}

/**
 * Parses the Markdown Glean's `search` tool answers with. The answer has to add up: a listing that
 * lost a result, or the cursor to the rest, is refused, because the import would take the items it
 * does not name as gone from Glean.
 *
 * Snippet lines are quoted with `>`, so nothing written in a document can pass for a result, a
 * field or a cursor.
 */
export function parseGleanSearchResults(text: string): GleanSearchPage {
  const [preamble, ...blocks] = text.replaceAll('\r\n', '\n').split(RULE)
  const failedSources = failedSourcesIn(blocks.at(-1) ?? '')

  const header = HEADER.exec(preamble)
  if (!header) {
    const hasResult = blocks.some((block) => RESULT_HEADING.test(block.trim().split('\n')[0]))
    if (hasResult || !/^No results found\b/m.test(preamble)) refuse('header')
    return { results: [], failedSources }
  }

  const results: GleanSearchResult[] = []
  for (const block of blocks) {
    const [heading, ...lines] = block.trim().split('\n')
    const match = RESULT_HEADING.exec(heading)
    if (!match) continue
    if (Number(match[1]) !== results.length + 1) refuse('result number')
    results.push(parseResult(match[2] ?? '', lines))
  }
  if (results.length !== Number(header[1])) refuse('result count')

  const cursor = header[2] ? (NEXT_CURSOR.exec(preamble)?.[1] ?? refuse('cursor')) : undefined
  return { results, cursor, failedSources }
}
