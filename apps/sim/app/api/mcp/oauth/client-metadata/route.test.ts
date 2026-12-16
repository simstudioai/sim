/**
 * @vitest-environment node
 */
import { resetEnvFlagsMock, resetEnvMock, setEnv, setEnvFlags } from '@sim/testing'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it } from 'vitest'
import { mcpOauthClientMetadataDocumentSchema } from '@/lib/api/contracts/mcp'
import { GET } from '@/app/api/mcp/oauth/client-metadata/route'

describe('GET /api/mcp/oauth/client-metadata', () => {
  afterEach(() => {
    resetEnvMock()
    resetEnvFlagsMock()
  })

  it('serves the configured document whatever host the request names', async () => {
    setEnv({ NEXT_PUBLIC_APP_URL: 'https://sim.example.com' })

    const response = await GET(
      new NextRequest('https://attacker.example/api/mcp/oauth/client-metadata', {
        headers: { host: 'attacker.example', 'x-forwarded-host': 'attacker.example' },
      }),
      undefined
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600')
    const document = mcpOauthClientMetadataDocumentSchema.parse(await response.json())
    expect(document.client_id).toBe('https://sim.example.com/api/mcp/oauth/client-metadata')
    expect(document.redirect_uris).toEqual(['https://sim.example.com/api/mcp/oauth/callback'])
  })

  it('keeps serving while the deployment does not present it, for grants already issued', async () => {
    setEnv({ NEXT_PUBLIC_APP_URL: 'https://sim.example.com' })
    setEnvFlags({ isMcpOauthClientMetadataDocumentEnabled: false })

    const response = await GET(
      new NextRequest('https://sim.example.com/api/mcp/oauth/client-metadata'),
      undefined
    )

    expect(response.status).toBe(200)
  })
})
