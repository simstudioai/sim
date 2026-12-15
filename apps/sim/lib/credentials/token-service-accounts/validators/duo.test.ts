import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateDuoServiceAccount } from '@/lib/credentials/token-service-accounts/validators/duo'

const FIELDS = {
  apiToken: 'testtesttesttesttesttesttesttesttesttest',
  domain: 'https://API-xxxxxxxx.duosecurity.com/',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
}

const fetchMock = vi.fn()
const ok = () => Response.json({ stat: 'OK', response: {} })
const forbidden = () => Response.json({ stat: 'FAIL', code: 40301 }, { status: 403 })

function duoAnswers(answers: Record<string, () => Response>) {
  fetchMock.mockImplementation(async (url: string) =>
    (answers[new URL(url).pathname] ?? forbidden)()
  )
}

beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => fetchMock.mockReset())

describe('validateDuoServiceAccount', () => {
  it.each([
    { path: '/auth/v2/check', api: 'Auth API' },
    { path: '/admin/v1/info/summary', api: 'Admin API' },
    { path: '/admin/v1/users', api: 'Admin API' },
    { path: '/admin/v1/logs/administrator', api: 'Admin API' },
  ])('tells an $api key apart when only $path accepts it', async ({ path, api }) => {
    duoAnswers({ [path]: ok })
    expect(await validateDuoServiceAccount(FIELDS)).toMatchObject({
      displayName: `Duo ${api} (api-xxxxxxxx.duosecurity.com)`,
      normalizedDomain: 'api-xxxxxxxx.duosecurity.com',
    })
  })

  it('refuses keys Duo only ever answers with forbidden, which may be unsigned', async () => {
    duoAnswers({})
    await expect(validateDuoServiceAccount(FIELDS)).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })

  it.each([
    { status: 401, code: 'invalid_credentials' },
    { status: 429, code: 'provider_unavailable' },
  ])('reports a $status as $code', async ({ status, code }) => {
    duoAnswers({ '/auth/v2/check': () => Response.json({ stat: 'FAIL' }, { status }) })
    await expect(validateDuoServiceAccount(FIELDS)).rejects.toMatchObject({ code })
  })

  it('does not take a 200 without Duo’s success envelope as proof', async () => {
    duoAnswers({ '/auth/v2/check': () => Response.json({ ok: true }) })
    await expect(validateDuoServiceAccount(FIELDS)).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
  })

  it('never sends the keys to a host that is not Duo’s', async () => {
    await expect(
      validateDuoServiceAccount({ ...FIELDS, domain: 'api-x.duosecurity.com.evil.example' })
    ).rejects.toMatchObject({ code: 'site_not_found' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
