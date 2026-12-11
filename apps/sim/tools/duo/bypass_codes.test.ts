import { describe, expect, it } from 'vitest'
import { redactApiKeys } from '@/lib/core/security/redaction'
import { duoCreateBypassCodesTool } from '@/tools/duo/create_bypass_codes'
import { duoVerifyPasscodeTool } from '@/tools/duo/verify_passcode'

const PARAMS = {
  accessToken: 'secret',
  domain: 'api-xxxxxxxx.duosecurity.com',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
  userId: 'DU1',
}

function sentBody(params: Record<string, unknown>) {
  return JSON.parse(String(duoCreateBypassCodesTool.request.body?.({ ...PARAMS, ...params })))
}

describe('duo_create_bypass_codes', () => {
  /** Duo's own defaults delete the user's codes and make ten that never expire. */
  it('makes one code that expires and keeps the existing codes unless told otherwise', () => {
    const safe = { count: '1', valid_secs: '3600', reuse_count: '1', preserve_existing: true }
    expect(sentBody({})).toEqual(safe)
    expect(sentBody({ count: '', validSecs: '', reuseCount: '', replaceExisting: 'yes' })).toEqual(
      safe
    )
  })

  it.each([{ validSecs: 0 }, { reuseCount: 0 }, { count: 11 }, { validSecs: 'soon' }])(
    'refuses a code that never expires or is otherwise out of bounds: %j',
    (params) => {
      expect(() => sentBody(params)).toThrow(/must be a whole number/)
    }
  )

  it('keeps the codes out of logged output', async () => {
    const result = await duoCreateBypassCodesTool.transformResponse?.(
      Response.json({ stat: 'OK', response: ['407176182'] })
    )
    expect(result?.output.codes).toEqual([{ secret: '407176182' }])
    expect(JSON.stringify(redactApiKeys(result?.output))).not.toContain('407176182')
  })

  it('keeps a code a person hands back out of logged input', () => {
    const [codeParam] = Object.keys(duoVerifyPasscodeTool.params).filter((name) =>
      name.startsWith('passcode')
    )
    expect(redactApiKeys({ [codeParam]: '407176182' })[codeParam]).not.toBe('407176182')
  })

  it.each([{ 0: '407176182' }, [407176182], '407176182'])(
    'errors on an answer that is not a list of codes: %j',
    async (response) => {
      await expect(
        duoCreateBypassCodesTool.transformResponse?.(Response.json({ stat: 'OK', response }))
      ).rejects.toThrow(/unexpected response/)
    }
  )
})
