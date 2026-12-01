import type { ExecutorOrganizationDelegatedPrincipal } from '@sim/auth/principal'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'

export interface OrganizationSearchToolCall {
  principal: ExecutorOrganizationDelegatedPrincipal
  /** The tool input, without the private provenance field the executor may attach. */
  input: Record<string, unknown>
  /** The raw executor call, for its headers, private provenance and cancellation. */
  request: InternalToolOperationCall
  signal: AbortSignal
}

/** One Organization Search tool: validates its input, calls its use cases, returns JSON. */
export type OrganizationSearchToolHandler = (call: OrganizationSearchToolCall) => Promise<Response>
