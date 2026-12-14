import type { ToolResponse } from '@/tools/types'

export interface FlooListAppsParams {
  apiKey: string
  orgId?: string
}

export interface FlooCreateAppParams {
  apiKey: string
  name: string
  orgId?: string
}

export interface FlooListDeploysParams {
  apiKey: string
  appId: string
}

/**
 * Floo tools call the Floo MCP server (`tools/call`), whose result shape is
 * the standard MCP result: a `content` array (text parts) plus an optional
 * `structuredContent` object. The text parts are surfaced verbatim and the
 * structured payload (or the JSON parsed from the text) as `result`.
 */
export interface FlooMcpResponse extends ToolResponse {
  output: {
    content: string
    result: Record<string, unknown> | unknown[] | null
    isError: boolean
  }
}

export type FlooListAppsResponse = FlooMcpResponse
export type FlooCreateAppResponse = FlooMcpResponse
export type FlooListDeploysResponse = FlooMcpResponse
