import { describe, expect, it } from 'vitest'
import { humanlessCreateInboxTool, humanlessGetInboxTool } from './index'
import { inboxUrl } from './utils'

describe('Humanless inboxes', () => {
  it('keeps the request on the identity endpoint', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    expect(inboxUrl(` ${id}`)).toBe(`https://api.usehumanless.com/v1/identities/${id}`)
    for (const input of ['../keys', 'x?query', `${id}/wait`, ''])
      expect(() => inboxUrl(input)).toThrow()
  })
  it('returns only test inbox fields', async () => {
    const data = {
      identity_id: 'id',
      email: 'qa@example.org',
      expires_at: '2026-12-22T00:00:00Z',
      channels: ['email'],
      status: 'active',
      totp_secret: 'private',
    }
    const created = await humanlessCreateInboxTool.transformResponse!(Response.json(data))
    expect(created.output).toEqual({
      identityId: 'id',
      email: data.email,
      expiresAt: data.expires_at,
    })
    const result = await humanlessGetInboxTool.transformResponse!(Response.json(data))
    expect(result.output).toEqual({ status: 'active', expiresAt: data.expires_at })
  })
})
