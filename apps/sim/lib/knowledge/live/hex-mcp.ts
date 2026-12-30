import { isRecordLike } from '@sim/utils/object'
import { isSameOrigin } from '@/lib/core/utils/validation'
import { readSearchCandidates } from '@/lib/knowledge/live/candidates'
import { dateSortDirection, hasDateBounds, nativeText } from '@/lib/knowledge/live/dates'
import { NativeSearchError, object } from '@/lib/knowledge/live/http'
import type { ManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'
import { isMcpToolError } from '@/lib/knowledge/live/managed-mcp-payload'
import type { NativeDocument, NativePage, NativeSearchInput } from '@/lib/knowledge/live/types'

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const MAX_CANDIDATES = 10
const MAX_CELL_PAGES = 8
const MAX_CONTENT_BYTES = 512 * 1024

function invalid(message: string): never {
  throw new NativeSearchError('unavailable', message)
}

/** The origin of the connected Hex host, which its search responses and editor links use. */
function hexOrigin(client: ManagedSearchMcpClient): string {
  if (!client.serverUrl) invalid('Hex connection has no workspace host.')
  return new URL(client.serverUrl).origin
}

async function workspace(client: ManagedSearchMcpClient): Promise<string> {
  const result = object(await client.call('get_me', {}))
  const id = object(result.org).id
  if (typeof id !== 'string' || !UUID.test(id))
    invalid('Hex did not identify the connected workspace.')
  return id
}

async function project(
  client: ManagedSearchMcpClient,
  id: string,
  workspaceId: string,
  origin: string
): Promise<NativeDocument | undefined> {
  const row = object(await client.call('get_project', { projectId: id }))
  if (
    row.id !== id ||
    row.type !== 'PROJECT' ||
    typeof row.title !== 'string' ||
    Buffer.byteLength(row.title, 'utf8') > 4096 ||
    (row.description !== null && typeof row.description !== 'string') ||
    row.trashedAt !== null ||
    typeof row.lastEditedAt !== 'string' ||
    !Number.isFinite(Date.parse(row.lastEditedAt))
  )
    return undefined
  const modifiedAt = new Date(row.lastEditedAt).toISOString()
  const content = `Hex project metadata, not notebook content.\n${row.description ?? ''}`
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES)
    invalid('Hex project metadata exceeds the 512 KiB text limit.')
  return {
    id,
    container: workspaceId,
    kind: 'project',
    title: row.title || 'Untitled Hex project',
    url: `${origin}/${workspaceId}/hex/${id}/draft/logic`,
    modifiedAt,
    revision: modifiedAt,
    content,
  }
}

/** Searches current project metadata with at most ten candidates and no continuation. */
export async function searchHexMcp(
  client: ManagedSearchMcpClient,
  input: NativeSearchInput
): Promise<NativePage> {
  const query = nativeText(input)
  if (!query || query.length > 400 || query.includes('*'))
    invalid('Hex requires nonempty search terms of at most 400 characters, without wildcards.')
  if (
    input.native?.project ||
    input.native?.browse ||
    input.native?.cursor ||
    input.native?.modifiers ||
    input.native?.termClauses?.length ||
    input.native?.keywordOnly ||
    input.native?.kind
  )
    invalid('Hex supports plain project search terms; other selectors are unsupported.')
  const origin = hexOrigin(client)
  const identifying = workspace(client)
  const searching = client.call('search_projects', { query })
  // The workspace is checked first, so its failure wins over the search's.
  searching.catch(() => {})
  const workspaceId = await identifying
  const result = object(await searching)
  if (
    result.orgId !== workspaceId ||
    typeof result.baseUrl !== 'string' ||
    !isSameOrigin(result.baseUrl, origin) ||
    !Array.isArray(result.projects) ||
    result.projects.length > 200
  )
    invalid('Hex returned an unsupported search response or a different workspace.')
  const ids = new Set<string>()
  let dropped = false
  for (const row of result.projects) {
    if (
      !isRecordLike(row) ||
      typeof row.projectId !== 'string' ||
      !UUID.test(row.projectId) ||
      (row.type !== 'project' && row.type !== 'app')
    ) {
      dropped = true
      continue
    }
    ids.add(row.projectId)
  }
  const limit = Math.max(1, Math.min(MAX_CANDIDATES, input.limit))
  const read = await readSearchCandidates(
    [...ids].slice(0, limit),
    3,
    (id) => project(client, id, workspaceId, origin),
    isMcpToolError
  )
  dropped ||= read.dropped
  const capped = ids.size > limit
  const localDates = hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters))
  return {
    documents: read.results,
    hasMore: capped || read.interrupted,
    partial: dropped || capped || localDates || read.interrupted,
    message: `Hex searches published and unpublished projects. Previews contain project metadata, not notebook evidence. Read a result for its available draft source cells. Search is bounded and has no continuation.${
      localDates ? ' Dates and date sorting cover only the retrieved candidates.' : ''
    }${capped ? ' The candidate limit was reached; narrow the query.' : ''}${
      dropped ? ' Unsupported or no-longer-readable project metadata was excluded.' : ''
    }${
      read.interrupted
        ? ' Hex stopped answering before every project was checked, so only the projects read in time are listed. Search again for the rest.'
        : ''
    }`,
  }
}

/** Hex exposes draft source cells, not the published app's rendered results or warehouse data. */
export async function readHexMcp(
  client: ManagedSearchMcpClient,
  reference: Pick<NativeDocument, 'id' | 'container' | 'kind' | 'revision'>
): Promise<NativeDocument> {
  if (
    !UUID.test(reference.id) ||
    !reference.container ||
    !UUID.test(reference.container) ||
    reference.kind !== 'project'
  )
    invalid('Invalid Hex project reference. Search again.')
  const origin = hexOrigin(client)
  const workspaceId = await workspace(client)
  if (workspaceId !== reference.container)
    invalid('The Hex workspace changed. Search again using the connected workspace.')
  const before = await project(client, reference.id, workspaceId, origin)
  if (!before || !reference.revision || before.revision !== reference.revision)
    invalid('The Hex project changed or is no longer readable. Search again.')
  const parts: string[] = []
  let bytes = 0
  const append = (text: string) => {
    bytes += Buffer.byteLength(text, 'utf8') + (parts.length ? 2 : 0)
    if (bytes > MAX_CONTENT_BYTES)
      invalid('Hex project exceeds the complete text limit of 512 KiB. Open it in Hex.')
    parts.push(text)
  }
  append(
    'Hex draft notebook source. This is not a published app snapshot. SQL and Python are source code, not query results. Rendered charts, outputs, attachments, and notebook section nesting are not included.'
  )
  append(before.content)
  const ids = new Set<string>()
  const staticIds = new Set<string>()
  const cursors = new Set<string>()
  let after: string | undefined
  for (let page = 0; page < MAX_CELL_PAGES; page++) {
    const result = object(
      await client.call('list_cells', {
        projectId: reference.id,
        limit: 100,
        ...(after ? { after } : {}),
      })
    )
    if (
      !Array.isArray(result.values) ||
      result.values.length > 100 ||
      !isRecordLike(result.pagination)
    )
      invalid('Hex returned an unsupported notebook cell page.')
    for (const row of result.values) {
      if (
        !isRecordLike(row) ||
        row.projectId !== reference.id ||
        typeof row.id !== 'string' ||
        !row.id ||
        row.id.length > 200 ||
        ids.has(row.id) ||
        typeof row.staticId !== 'string' ||
        !row.staticId ||
        row.staticId.length > 200 ||
        staticIds.has(row.staticId) ||
        typeof row.cellType !== 'string' ||
        !/^[A-Z_]{1,64}$/.test(row.cellType) ||
        (row.label !== null && typeof row.label !== 'string') ||
        !isRecordLike(row.contents)
      )
        invalid('Hex returned mismatched or incomplete notebook cells.')
      ids.add(row.id)
      staticIds.add(row.staticId)
      let source: string | undefined
      for (const [type, key] of [
        ['CODE', 'codeCell'],
        ['SQL', 'sqlCell'],
        ['MARKDOWN', 'markdownCell'],
      ] as const) {
        const value = row.contents[key]
        if (row.cellType === type) {
          if (!isRecordLike(value) || typeof value.source !== 'string')
            invalid('Hex returned an incomplete source cell.')
          source = value.source
        } else if (value !== null) invalid('Hex returned an unsupported source cell.')
      }
      append(
        `Cell ${row.staticId} (${row.cellType})${row.label ? `: ${row.label}` : ''}\n${source ?? 'Source and rendered output are not available for this cell type.'}`
      )
    }
    const next = result.pagination.after
    if (next === undefined || next === null || next === '') {
      const current = await project(client, reference.id, workspaceId, origin)
      if (!current || current.revision !== before.revision)
        invalid('The Hex project changed while it was being read. Search again.')
      if ((await workspace(client)) !== workspaceId)
        invalid('The Hex workspace changed while it was being read. Search again.')
      return { ...current, content: parts.join('\n\n') }
    }
    if (
      typeof next !== 'string' ||
      next.length > 2048 ||
      !result.values.length ||
      cursors.has(next)
    )
      invalid('Hex returned an invalid notebook pagination cursor.')
    cursors.add(next)
    after = next
  }
  return invalid('Hex notebook exceeds the complete-read page limit. Open it in Hex.')
}
