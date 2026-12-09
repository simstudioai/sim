import { beforeEach, describe, expect, it, vi } from 'vitest'
import { validateAtlassianServiceAccount } from '@/lib/credentials/atlassian-service-account'

const fetchMock = vi.fn<typeof fetch>()

describe('Atlassian service-account identity verification', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValueOnce(Response.json({ cloudId: 'cloud-1' }))
  })

  it('verifies a Confluence-only token without requiring Jira access', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ accountId: 'bot-1', displayName: 'Search bot', email: 'bot@example.test' })
    )
    expect(
      await validateAtlassianServiceAccount('token', 'acme.atlassian.net', 'confluence')
    ).toEqual({
      accountId: 'bot-1',
      displayName: 'Search bot',
      cloudId: 'cloud-1',
      emailAddress: 'bot@example.test',
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://api.atlassian.com/ex/confluence/cloud-1/wiki/rest/api/user/current',
      expect.objectContaining({
        headers: { Authorization: 'Bearer token', Accept: 'application/json' },
      })
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([401])(
    'does not retry another product when Confluence rejects authentication (%s)',
    async (status) => {
      fetchMock.mockResolvedValueOnce(Response.json({ message: 'Rejected' }, { status }))
      await expect(
        validateAtlassianServiceAccount('token', 'acme.atlassian.net', 'confluence')
      ).rejects.toMatchObject({
        code: 'invalid_credentials',
        status,
      })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
  )
  it('rejects non-Atlassian hosts before sending any credential', async () => {
    await expect(
      validateAtlassianServiceAccount('token', 'localhost', 'confluence')
    ).rejects.toMatchObject({ code: 'site_not_found' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
