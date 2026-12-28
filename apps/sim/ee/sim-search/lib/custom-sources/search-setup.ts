import { organizationMcpSource } from '@sim/db/schema'
import type { ManagedMcpToolSnapshot } from '@sim/db/schema'
import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import type {
  CustomSearchCheck,
  CustomSearchSetup,
  CustomSearchTrial,
} from '@/lib/api/contracts/custom-search-setup'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type CustomSearchCall,
  type CustomSearchStep,
  ORDINARY_QUERY,
  readCustomSource,
  runCustomSearchStep,
  withoutAccessLinks,
} from '@/lib/custom-mcp/search-engine'
import { fillTemplate, isKnownFormat, placeholders } from '@/lib/custom-mcp/search-template'
import type { DbTransaction } from '@/lib/db/types'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type { NativeDocument } from '@/lib/knowledge/live/types'
import { compileMcpToolSchema, describeMcpArgumentError } from '@/lib/mcp/tool-schema'

const SEARCH_VALUES: Record<string, unknown> = {
  query: ORDINARY_QUERY,
  limit: 50,
  startDate: '2026-01-01T00:00:00.000Z',
  endDate: '2026-02-01T00:00:00.000Z',
  modifiedAfter: '2026-01-01T00:00:00.000Z',
  modifiedBefore: '2026-02-01T00:00:00.000Z',
}
const SAMPLE_RESULTS = 3
const SAMPLE_CHARACTERS = 500

/** What Sim already knows how to search, by the server's address. */
export function presetSearchSetup(url: string | null): CustomSearchSetup | null {
  if (!url || !URL.canParse(url) || new URL(url).hostname !== 'mcp.zip.com') return null
  const requests = {
    hits: 'hits',
    title: 'name',
    url: 'request_link',
    snippet: 'request_number',
    modifiedAt: 'last_updated_at',
    nextCursor: 'cursor',
  }
  const requestSearch = (field: string) => ({
    tool: 'list_purchase_requisitions',
    arguments: { [field]: '{query}', page_size: '{limit}', cursor: '{cursor}' },
    ranked: false,
  })
  return {
    linkHosts: ['ziphq.com', 'zip.com'],
    recordTypes: [
      {
        name: 'Vendors',
        searches: [
          {
            tool: 'list_vendors',
            arguments: { name: '{query}', page_size: '{limit}', cursor: '{cursor}' },
            ranked: false,
          },
        ],
        results: {
          hits: 'hits',
          title: 'name',
          url: 'vendor_link',
          modifiedAt: 'updated_at',
          nextCursor: 'cursor',
        },
        read: {
          tool: 'get_vendor',
          arguments: { guid: '{record.guid}' },
          title: 'name',
          url: 'vendor_link',
          modifiedAt: 'updated_at',
        },
      },
      {
        name: 'Requests',
        searches: [requestSearch('vendor_name_key'), requestSearch('requester_name_key')],
        results: requests,
        read: {
          tool: 'get_purchase_requisition',
          arguments: { guid: '{record.guid}' },
          title: 'name',
          url: 'request_link',
          modifiedAt: 'last_updated_at',
        },
      },
    ],
  }
}

/** Everything wrong with a setup that the tools' own definitions show, before any call is made. */
export function checkSearchSetup(
  setup: CustomSearchSetup,
  readTools: readonly ManagedMcpToolSnapshot[]
): string[] {
  const byName = new Map(readTools.map((tool) => [tool.name, tool]))
  const issues: string[] = []
  const checkTool = (where: string, name: string, args: Record<string, unknown>) => {
    const tool = byName.get(name)
    if (!tool) {
      issues.push(`${where}: ${name} is not a read tool of this source.`)
      return undefined
    }
    const inputs = tool.inputSchema.properties
    if (isRecordLike(inputs))
      for (const key of Object.keys(args))
        if (!Object.hasOwn(inputs, key))
          issues.push(
            `${where}: ${name} has no input ${key}. It takes ${Object.keys(inputs).join(', ')}.`
          )
    for (const { name: placeholder, format } of placeholders(args))
      if (format && !isKnownFormat(format))
        issues.push(`${where}: {${placeholder}:${format}} has an unknown format.`)
    return tool
  }
  const checkStep = (where: string, step: { tool: string; arguments: Record<string, unknown> }) => {
    const known = issues.length
    const tool = checkTool(where, step.tool, step.arguments)
    for (const { name } of placeholders(step.arguments))
      if (name !== 'cursor' && !Object.hasOwn(SEARCH_VALUES, name))
        issues.push(`${where}: {${name}} is not a value Search has.`)
    if (!tool || issues.length > known) return
    let accepts: ReturnType<typeof compileMcpToolSchema>
    try {
      accepts = compileMcpToolSchema({ type: 'object', ...tool.inputSchema })
    } catch {
      issues.push(`${where}: Sim cannot read the inputs of ${step.tool}.`)
      return
    }
    /** With every filter, and with none: an optional one must not be the only thing that fits. */
    const cases: [string, Record<string, unknown>][] = [
      ['every filter', SEARCH_VALUES],
      ['no filters', { query: SEARCH_VALUES.query, limit: 1 }],
    ]
    for (const [label, values] of cases) {
      const args = fillTemplate(step.arguments, (name) => values[name]) ?? {}
      if (accepts(args)) continue
      const [error] = accepts.errors ?? []
      issues.push(
        `${where}: ${step.tool} refuses these arguments with ${label}: ${error ? describeMcpArgumentError(error) : 'they do not fit its inputs'}. Sent ${truncate(JSON.stringify(args), SAMPLE_CHARACTERS)}`
      )
      return
    }
  }
  for (const type of setup.recordTypes) {
    type.searches.forEach((search, index) => {
      const where = `${type.name}, search ${index + 1}`
      checkStep(where, search)
      if (!placeholders(search.arguments).some(({ name }) => name === 'query'))
        issues.push(`${where}: no argument uses {query}.`)
    })
    if (type.list) {
      checkStep(`${type.name}, list`, type.list)
      if (placeholders(type.list.arguments).some(({ name }) => name === 'query'))
        issues.push(`${type.name}, list: a list runs without words, so it cannot use {query}.`)
    }
    const where = `${type.name}, read`
    checkTool(where, type.read.tool, type.read.arguments)
    const opening = placeholders(type.read.arguments)
    if (!opening.length) issues.push(`${where}: no argument uses {record.<path>}.`)
    for (const { name } of opening)
      if (!name.startsWith('record.'))
        issues.push(`${where}: {${name}} should be {record.${name}}, a value from the result.`)
  }
  return issues
}

/** A failure with the server's own words, which only an admin setting Search up is shown. */
export function withServerWords({ message, providerMessages }: NativeSearchError): string {
  const said = providerMessages.filter(Boolean).join(' ')
  return said ? `${message} The server said: ${withoutAccessLinks(said)}` : message
}

/** A timeout, a limit or an expired sign-in says nothing about the setup itself. */
function failedCheck(error: unknown): CustomSearchCheck {
  if (!(error instanceof NativeSearchError))
    return { status: 'unconfirmed', message: 'The source did not answer. Try again.' }
  const unclear =
    error.status !== 'unavailable' ||
    error.diagnosticCode === 'request_budget_exceeded' ||
    error.diagnosticCode === 'provider_retryable'
  return { status: unclear ? 'unconfirmed' : 'failed', message: withServerWords(error) }
}

const sampleOf = ({ title, url, content, modifiedAt, eventStartAt, author }: NativeDocument) => ({
  title,
  url,
  text: truncate(content, SAMPLE_CHARACTERS),
  ...(modifiedAt ? { modifiedAt } : {}),
  ...(eventStartAt ? { startsAt: eventStartAt } : {}),
  ...(author ? { author } : {}),
})

/** Empty is enough only for a step whose results another search has already shown how to read. */
const proven = ({ status }: CustomSearchCheck, step: { results?: unknown } | undefined) =>
  status === 'passed' || (status === 'empty' && !step?.results)

/**
 * Runs each search on the admin's own account with the code Search uses, and opens a result of each
 * record type. The source must answer every search. One that finds nothing may still be saved when
 * another search of the record type proved how the same results are read and opened.
 */
export async function trySearchSetup(input: {
  setup: CustomSearchSetup
  queries: readonly string[]
  call: CustomSearchCall
  signal: AbortSignal
}): Promise<CustomSearchTrial> {
  const { setup, queries, call, signal } = input
  const recordTypes = await Promise.all(
    setup.recordTypes.map(async (type) => {
      let opened: NativeDocument | undefined
      const run = async (
        step: CustomSearchStep,
        words: readonly string[]
      ): Promise<CustomSearchCheck & { samples: ReturnType<typeof sampleOf>[] }> => {
        let unclear: CustomSearchCheck | undefined
        for (const query of words) {
          try {
            const page = await runCustomSearchStep(
              setup,
              type,
              step,
              call,
              { query, limit: 10, scopes: [] },
              signal
            )
            const [first] = page.documents
            if (!first && page.message)
              return {
                status: 'failed',
                message: page.message,
                samples: [],
              }
            if (!first) continue
            opened ??= first
            return {
              status: 'passed',
              ...(query ? { query } : {}),
              ...(page.message ? { message: page.message } : {}),
              samples: page.documents.slice(0, SAMPLE_RESULTS).map(sampleOf),
            }
          } catch (error) {
            const failure = failedCheck(error)
            if (failure.status === 'failed') return { ...failure, samples: [] }
            unclear = failure
          }
        }
        return {
          status: 'empty',
          message:
            'Found nothing. Use words you know match a record, and check where the setup reads the results.',
          ...unclear,
          samples: [],
        }
      }
      const [searches, list] = await Promise.all([
        Promise.all(type.searches.map((search) => run(search, queries))),
        type.list ? run(type.list, ['']) : undefined,
      ])
      let read: CustomSearchCheck & { samples: ReturnType<typeof sampleOf>[] } = {
        status: 'empty',
        message: 'No result to open.',
        samples: [],
      }
      if (opened) {
        try {
          const document = await readCustomSource({
            setup,
            call,
            reference: opened,
            needsText: true,
          })
          /** A title copied from the result matches it whatever was opened. */
          const copied = placeholders(type.read.title).some(({ name }) =>
            name.startsWith('record.')
          )
          const text = copied ? document.content : `${document.title}\n${document.content}`
          const same =
            text.includes(opened.title) ||
            (JSON.parse(opened.id) as unknown[]).some(
              (value) => String(value).length > 3 && text.includes(String(value))
            )
          read = same
            ? { status: 'passed', samples: [sampleOf(document)] }
            : {
                status: 'failed',
                message: 'The opened record does not mention the result it was opened from.',
                samples: [sampleOf(document)],
              }
        } catch (error) {
          read = { ...failedCheck(error), samples: [] }
        }
      }
      const passes =
        read.status === 'passed' &&
        searches.some(({ status }) => status === 'passed') &&
        searches.every((search, index) => proven(search, type.searches[index])) &&
        (!list || proven(list, type.list))
      return { name: type.name, passes, searches, ...(list ? { list } : {}), read }
    })
  )
  return { passes: recordTypes.every(({ passes }) => passes), recordTypes }
}

/** Replaces the setup the admin saw. A null setup turns Search off for the source. */
export async function saveSearchSetup(
  tx: DbTransaction,
  source: { id: string; searchSetupRevision: number },
  expectedRevision: number,
  setup: CustomSearchSetup | null
) {
  if (source.searchSetupRevision !== expectedRevision)
    throw new OrchestrationError(
      'conflict',
      'Someone else changed how Search uses this source. Read it again before you save.'
    )
  const revision = source.searchSetupRevision + 1
  await tx
    .update(organizationMcpSource)
    .set({
      searchSetup: setup,
      searchSetupRevision: revision,
      searchSetupBrokenAt: null,
      searchSetupBrokenReason: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(organizationMcpSource.id, source.id),
        eq(organizationMcpSource.searchSetupRevision, expectedRevision)
      )
    )
  return revision
}
