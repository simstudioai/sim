import { describe, expect, it } from 'vitest'
import { humanlessCreateInboxTool, humanlessGetInboxTool } from '@/tools/humanless'
import { inboxUrl } from '@/tools/humanless/utils'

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
    const create = humanlessCreateInboxTool.transformResponse
    const get = humanlessGetInboxTool.transformResponse
    if (!create || !get) throw new Error('Missing inbox transform')
    const created = await create(Response.json(data))
    expect(created.output).toEqual({
      identityId: 'id',
      email: data.email,
      expiresAt: data.expires_at,
    })
    const result = await get(Response.json(data))
    const persistent = await get(Response.json({ ...data, expires_at: null }))
    expect(persistent.output.expiresAt).toBeNull()
    expect(humanlessGetInboxTool.outputs?.expiresAt).toMatchObject({ nullable: true })
    expect(result.output).toMatchObject({ status: 'active', expiresAt: data.expires_at })
    expect(result.output).not.toHaveProperty('totp_secret')
  })
  it('checks a paused SMS and TOTP identity without returning phone or seed', async () => {
    const get = humanlessGetInboxTool.transformResponse
    if (!get) throw new Error('Missing identity transform')
    const result = await get(
      Response.json({
        status: 'active',
        channels: ['sms', 'totp'],
        paused: { reason: 'private' },
        require_approval: true,
        totp_secret: 'private',
        phone: 'private',
      })
    )
    expect(result.output).toEqual({
      status: 'active',
      expiresAt: null,
      hasEmail: false,
      hasSms: true,
      hasTotp: true,
      paused: true,
      requiresApproval: true,
    })
  })
})
