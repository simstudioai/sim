export const FLOO_MCP_URL = 'https://api.getfloo.com/mcp'

/** Builds the JSON-RPC `tools/call` body for one Floo MCP tool. */
export function flooMcpCallBody(toolName: string, args: Record<string, unknown>) {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  }
}

interface McpContentPart {
  type?: string
  text?: string
}

interface McpToolResult {
  content?: McpContentPart[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/**
 * Unpacks a JSON-RPC response from the Floo MCP server into the shared tool
 * output shape: the concatenated text content, and the structured payload
 * (or the JSON parsed from that text) as `result`.
 */
export async function parseFlooMcpResponse(response: Response) {
  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`Floo API error (${response.status}): ${errorText}`)
  }

  const data = (await response.json()) as {
    result?: McpToolResult
    error?: { message?: string }
  }

  if (data.error) {
    throw new Error(`Floo MCP error: ${data.error.message ?? 'Unknown error'}`)
  }

  const result = data.result ?? {}
  const content = (result.content ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n')

  let parsed: Record<string, unknown> | unknown[] | null = result.structuredContent ?? null
  if (parsed === null && content) {
    try {
      parsed = JSON.parse(content) as Record<string, unknown> | unknown[]
    } catch {
      parsed = null
    }
  }

  return {
    success: !result.isError,
    output: {
      content,
      result: parsed,
      isError: result.isError ?? false,
    },
  }
}

export const FLOO_MCP_OUTPUTS = {
  content: {
    type: 'string' as const,
    description: 'Text content returned by the Floo MCP tool',
  },
  result: {
    type: 'json' as const,
    description: 'Structured result returned by the Floo MCP tool',
    optional: true,
  },
  isError: {
    type: 'boolean' as const,
    description: 'Whether the Floo MCP tool reported an error',
  },
}
