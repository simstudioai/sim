import { describe, expect, it } from 'vitest'
import { redactApiKeys } from '@/lib/core/security/redaction'
import { duoCreateHardwareTokenTool } from '@/tools/duo/create_hardware_token'
import { duoGetIdentityVerificationTool } from '@/tools/duo/get_identity_verification'
import { mapDuoActivity, mapDuoAdmin, mapDuoIntegration } from '@/tools/duo/records'
import { duoStartIdentityVerificationTool } from '@/tools/duo/start_identity_verification'

const AUTH = {
  accessToken: 'secret',
  domain: 'api-xxxxxxxx.duosecurity.com',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
}
const ok = (response: unknown) => Response.json({ stat: 'OK', response })

describe('Duo records that carry credentials', () => {
  it('never returns an application secret key, even masked', () => {
    const mapped = mapDuoIntegration({
      integration_key: 'DI1',
      secret_key: '************************************RZsN',
      adminapi_read_log: 1,
      adminapi_write_resource: 0,
    })
    expect(JSON.stringify(mapped)).not.toContain('RZsN')
    expect(mapped.permissions).toEqual({ read_log: true, write_resource: false })
  })

  it("never returns a pending administrator's activation link", () => {
    const link = 'https://admin-x.duosecurity.com/admins/activation/abc'
    expect(JSON.stringify(mapDuoAdmin({ admin_id: 'DE1', activation_url: link }))).not.toContain(
      link
    )
  })

  it('keeps hardware token secrets out of logged input', () => {
    const typed = Object.fromEntries(
      Object.keys(duoCreateHardwareTokenTool.params)
        .filter((name) => /secret|private|aes/i.test(name))
        .map((name) => [name, 'TOKENSEED'])
    )
    expect(Object.keys(typed)).toHaveLength(3)
    expect(JSON.stringify(redactApiKeys(typed))).not.toContain('TOKENSEED')
  })

  it('never returns an identity verification access code', async () => {
    const result = await duoStartIdentityVerificationTool.transformResponse?.(
      ok({ access_code: '123456', inquiry_id: 'inq_1', status: 'created' })
    )
    expect(JSON.stringify(result?.output)).not.toContain('123456')
  })

  it('masks a secret Duo records in activity details', () => {
    const activity = mapDuoActivity({
      action: { name: 'integration_skey_view', details: { skey: 'S', client_secret: 'CS' } },
      actor: { key: 'DE1', details: { api_token: 'T' } },
    })
    expect(JSON.stringify(activity)).not.toMatch(/"(CS|T)"/)
  })
})

describe('a Duo identity verification counts as verified', () => {
  const read = async (response: unknown) =>
    (await duoGetIdentityVerificationTool.transformResponse?.(ok(response)))?.output

  it('only when Duo reports it verified', async () => {
    expect(await read({ inquiry_id: 'inq_1', status: 'verified' })).toMatchObject({
      found: true,
      verified: true,
    })
  })

  it.each(['created', 'started', 'expired', 'failed', 'unknown', 'VERIFIED', undefined])(
    'never for the status %s',
    async (status) => {
      expect(await read({ inquiry_id: 'inq_1', status })).toMatchObject({ verified: false })
    }
  )

  it('and not when there is no verification at all', async () => {
    expect(await read({})).toMatchObject({ found: false, verified: false })
  })

  it('and not for an earlier verification than the one named', async () => {
    const output = await duoGetIdentityVerificationTool.transformResponse?.(
      ok({ inquiry_id: 'inq_old', status: 'verified' }),
      { ...AUTH, userId: 'DU1', inquiryId: 'inq_new' }
    )
    expect(output?.output).toMatchObject({ found: false, verified: false })
  })
})
