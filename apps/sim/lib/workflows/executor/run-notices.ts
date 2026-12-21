import { toArray, toRecord } from '@sim/utils/object'
import type { V2WorkflowRunNotice } from '@/lib/api/contracts/v2/workflows'
import { organizationSearchToolId } from '@/lib/internal/organization-search/catalog'
import { isWorkflowBlockType } from '@/executor/constants'
import type { BlockLog } from '@/executor/types'

const ORGANIZATION_SEARCH_BLOCK_TYPE = 'organization'
const ORGANIZATION_SEARCH_TOOL_ID = organizationSearchToolId('search')

/**
 * What each Organization Search in a block returned, from its output as a block log or a trace
 * span records it: the block's own search, or each its agent called.
 */
function organizationSearchResults(blockType: unknown, output: unknown): unknown[] {
  if (blockType === ORGANIZATION_SEARCH_BLOCK_TYPE) return [output]
  return toArray(toRecord(toRecord(output).toolCalls).list)
    .map(toRecord)
    .filter((call) => call.name === ORGANIZATION_SEARCH_TOOL_ID)
    .map((call) => call.result)
}

/**
 * What each Organization Search in a recorded trace returned: an Organization block span's output,
 * and an Agent's calls, read both from its span's recorded tool calls and from its tool child
 * spans (one is enough; repeats collapse into one notice). A child run's span, from a Workflow or
 * Workflow Input block or a workflow an Agent called as a tool, is not entered: a run's own block
 * logs hold none of its child run's blocks.
 */
function tracedOrganizationSearchResults(spans: unknown): unknown[] {
  return toArray(spans).flatMap((value) => {
    const span = toRecord(value)
    const own = span.blockId
      ? organizationSearchResults(span.type, span.output)
      : span.type === 'tool' && span.name === ORGANIZATION_SEARCH_TOOL_ID
        ? [span.output]
        : []
    const isChildRun =
      Boolean(span.childExecutionId) ||
      (span.blockId && typeof span.type === 'string' && isWorkflowBlockType(span.type))
    return isChildRun ? own : [...own, ...tracedOrganizationSearchResults(span.children)]
  })
}

function noticesFrom(results: unknown[]): V2WorkflowRunNotice[] {
  const connectUrls = new Set<string>()
  for (const result of results) {
    const retrieval = toRecord(toRecord(result).retrieval)
    if (retrieval.reason === 'no_connected_sources' && typeof retrieval.connectUrl === 'string')
      connectUrls.add(retrieval.connectUrl)
  }
  return [...connectUrls].map((connectUrl) => ({
    code: 'organization_search_not_connected',
    message: `Organization Search had no connected sources to search: the person running this workflow has none connected that the organization approved for Search. Connect one at ${connectUrl} (or ask an admin to approve a source), then run the workflow again.`,
    connectUrl,
  }))
}

/**
 * What a run met that its status and output do not show, read from the results its blocks
 * recorded, once each. An Organization Search with no connected source to search, because the
 * person running the workflow has none, still completes.
 */
export function collectRunNotices(logs: readonly BlockLog[] | undefined): V2WorkflowRunNotice[] {
  return noticesFrom(
    (logs ?? []).flatMap((log) => organizationSearchResults(log.blockType, log.output))
  )
}

/** {@link collectRunNotices} for a finished run, read from the trace spans its log persisted. */
export function collectTracedRunNotices(traceSpans: unknown): V2WorkflowRunNotice[] {
  return noticesFrom(tracedOrganizationSearchResults(traceSpans))
}
