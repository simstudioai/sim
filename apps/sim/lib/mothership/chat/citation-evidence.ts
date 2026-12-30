import { toArray, toRecordOrNull } from '@sim/utils/object'
import type { AgentCliRawResult } from '@/lib/mothership/generated/agent-cli'

export interface RetrievalCitationBlock {
  toolCall?: {
    name: string
    status: string
    params?: Record<string, unknown>
    result?: { success: boolean; output?: unknown }
  }
}

type RetrievalCitationSource = {
  url: string
  title?: string
  siteName?: string
  connectorType?: string
  author?: string
  updatedAt?: string
  snippet?: string
}

const WEB_TOOLS = new Set(['web_search', 'web_fetch'])
/** Tools whose successful results supply sources: connected-source retrieval and public web research. */
const CITATION_TOOLS = new Set([
  'search_workspace',
  'read_document',
  'list_my_activity',
  'search_experts',
  ...WEB_TOOLS,
])

/** The CLI commands that run a retrieval tool as a Sim service, and the tool each one runs. */
export const CLI_RETRIEVAL_SERVICES: Readonly<Record<string, string>> = {
  cli_search_query: 'search_workspace',
  cli_search_read: 'read_document',
}

/** Every field of the result Sim's CLI handler returns; the worker's own result adds others. */
const SIM_CLI_RESULT_FIELDS: Record<keyof AgentCliRawResult, true> = {
  sinkError: true,
  exitCode: true,
  stdout: true,
  stderr: true,
  observations: true,
  resources: true,
}

/** Parsed CLI stdout by result, so a streaming answer parses each result once, not per render. */
const parsedStdout = new WeakMap<object, unknown>()

/**
 * The citation tool a call ran and that tool's own output, or null when the call cannot supply
 * sources. A CLI command qualifies only when Sim ran it as that tool's service with no file to
 * write, and the recorded result is the one Sim's handler returned: its stdout is then the tool's
 * own result, never the worker's copy that a model-written `jq` stage shaped. A saved call holds
 * the compacted evidence in place of its stdout.
 */
export function citationToolOutput(
  toolName: string,
  output: unknown,
  params: Record<string, unknown> | undefined
): { toolName: string; output: unknown } | null {
  if (CITATION_TOOLS.has(toolName)) return { toolName, output }
  if (!Object.hasOwn(CLI_RETRIEVAL_SERVICES, toolName)) return null
  const service = CLI_RETRIEVAL_SERVICES[toolName]
  const request = toRecordOrNull(params?.request)
  const invocation = toRecordOrNull(request?.invocation)
  if (
    !request ||
    request.sink !== undefined ||
    invocation?.kind !== 'service' ||
    invocation.name !== service
  )
    return null
  const record = toRecordOrNull(output)
  if (!record || !Object.hasOwn(record, 'stdout')) return { toolName: service, output }
  if (
    typeof record.stdout !== 'string' ||
    Object.keys(record).some((key) => !Object.hasOwn(SIM_CLI_RESULT_FIELDS, key))
  )
    return null
  if (!parsedStdout.has(record)) parsedStdout.set(record, parseCitationRecord(record.stdout))
  return { toolName: service, output: parsedStdout.get(record) }
}

/** Web research only cites in Search Assistant; elsewhere its results carry no citation handles. */
export function isWebResearchTool(toolName: string): boolean {
  return WEB_TOOLS.has(toolName)
}

/**
 * A result in retrieval's citation fields. A web page names its address `url` and its heading
 * `title`, and leaves its site name and summary to the link preview; a compacted page already
 * carries the citation fields.
 */
export function toCitationResult(
  toolName: string,
  result: Record<string, unknown>
): Record<string, unknown> {
  if (toolName === 'list_my_activity' && typeof result.documentName !== 'string')
    return {
      citationId: result.citationId,
      citationUrl: result.citationUrl,
      documentId: result.documentId,
      documentName: result.title,
      connectorType: result.source,
      sourceDate: result.timestamp,
      content: result.snippet,
    }
  if (toolName === 'search_experts' && typeof result.documentName !== 'string')
    return {
      citationId: result.citationId,
      citationUrl: result.citationUrl,
      documentId: result.documentId,
      documentName: result.title,
      connectorType: result.source,
      sourceDate: result.date,
    }
  if (!isWebResearchTool(toolName) || typeof result.citationUrl === 'string') return result
  return {
    citationId: result.citationId,
    citationUrl: result.url,
    ...(typeof result.title === 'string' && result.title.trim()
      ? { documentName: result.title }
      : {}),
  }
}

export function parseCitationRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return parseCitationRecord(JSON.parse(value))
    } catch {
      return null
    }
  }
  return toRecordOrNull(value)
}

/**
 * The entries of one tool result that may each be a source. Activity lists its entries under
 * `items`, and expert search its evidence under each expert and outside contributor; a saved
 * result, once compacted, keeps them under `results` like every other tool.
 */
export function citationResults(toolName: string, data: Record<string, unknown>): unknown[] {
  if (toolName === 'list_my_activity' && Array.isArray(data.items)) return data.items
  if (toolName === 'search_experts' && Array.isArray(data.experts))
    return [...data.experts, ...toArray(data.otherContributors)].flatMap((person) =>
      toArray(toRecordOrNull(person)?.evidence)
    )
  return Array.isArray(data.results) ? data.results : [data]
}

/** Only successful retrieval and web research results may supply source destinations. */
export function collectRetrievalCitationEvidence(blocks: readonly RetrievalCitationBlock[]) {
  const evidence = new Map<string, RetrievalCitationSource>()
  for (const block of blocks) {
    const call = block.toolCall
    if (!call || call.status !== 'success' || !call.result?.success) continue
    const ran = citationToolOutput(call.name, call.result.output, call.params)
    if (!ran) continue
    const output = parseCitationRecord(ran.output)
    if (!output || output.success === false) continue
    const data = parseCitationRecord(output.data) ?? output
    const results = citationResults(ran.toolName, data)
    for (const raw of results) {
      const record = parseCitationRecord(raw)
      const result = record && toCitationResult(ran.toolName, record)
      if (
        !result ||
        typeof result.citationId !== 'string' ||
        typeof result.citationUrl !== 'string'
      )
        continue
      try {
        const url = new URL(result.citationUrl)
        // A web page can steer a fetched URL, so `https://trusted.example@other.example` never cites.
        if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
        if (url.username || url.password) continue
      } catch {
        continue
      }
      if (evidence.has(result.citationId)) continue
      const siteName =
        typeof result.siteName === 'string' ? result.siteName : result.knowledgeBaseName
      const updatedAt = result.sourceDate ?? result.sourceModifiedAt
      evidence.set(result.citationId, {
        url: result.citationUrl,
        ...(typeof result.documentName === 'string' ? { title: result.documentName } : {}),
        ...(typeof siteName === 'string' ? { siteName } : {}),
        ...(typeof result.connectorType === 'string'
          ? { connectorType: result.connectorType }
          : {}),
        ...(typeof result.author === 'string' ? { author: result.author } : {}),
        ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
        ...(typeof result.content === 'string' ? { snippet: result.content.slice(0, 500) } : {}),
      })
    }
  }
  return evidence
}
