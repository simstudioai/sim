import type { OrganizationToolResponse } from '@/tools/organization/types'

/** Drops blank optional fields so a cleared block field means "not set", not an empty value. */
export function presentFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) =>
        value !== undefined && value !== null && !(typeof value === 'string' && !value.trim())
    )
  )
}

/** Each tool's output is its Search MCP tool's result, unchanged. */
export async function organizationToolOutput(
  response: Response
): Promise<OrganizationToolResponse> {
  return { success: true, output: await response.json() }
}
