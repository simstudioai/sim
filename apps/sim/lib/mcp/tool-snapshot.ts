import type { ManagedMcpToolSnapshot } from '@sim/db/schema'
import type { McpTool, McpToolAnnotations } from '@/lib/mcp/types'

/** A server that calls a tool destructive has said it can write, whatever its read-only hint says. */
function declaredReadOnly(annotations: McpToolAnnotations | undefined) {
  if (annotations?.destructiveHint) return { declaredReadOnly: false }
  return annotations?.readOnlyHint === undefined
    ? {}
    : { declaredReadOnly: annotations.readOnlyHint }
}

/** The persisted view of discovered tools: what a managed connection lists without connecting. */
export function toManagedMcpToolSnapshots(tools: readonly McpTool[]): ManagedMcpToolSnapshot[] {
  return tools.map((tool) => ({
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...declaredReadOnly(tool.annotations),
  }))
}
