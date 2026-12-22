import { describe, expect, it } from 'vitest'
import { McpError, McpOauthTimeoutError } from '@/lib/mcp/types'
import { createCredentialGroupInternalErrorPolicy } from '@/app/api/workspaces/[id]/credential-groups/error-policy'

describe('createCredentialGroupInternalErrorPolicy', () => {
  const policy = createCredentialGroupInternalErrorPolicy('Failed to connect account')

  it("answers a connector's authorization server that timed out with a 504, not a Sim fault", () => {
    const rendered = policy.project(
      new Error('Connection failed', { cause: new McpOauthTimeoutError('mcp.example.com', 30000) })
    )

    expect(rendered?.status).toBe(504)
    expect(JSON.stringify(rendered)).not.toContain('mcp.example.com')
  })

  it('leaves any other MCP failure to the generic handling', () => {
    expect(policy.project(new McpError('MCP response body exceeded 1 bytes'))).toBeNull()
  })
})
