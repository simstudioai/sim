import { createExecutionContext } from '@sim/testing'
import { maskClientMock, maskClientMockFns } from '@sim/testing/mocks/mask-client.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkPasscode, confirmPerson } from '@/lib/internal/duo/operations'
import { WriteStubPolicy } from '@/lib/workflows/dry-run'
import { sampleToolOutput } from '@/lib/workflows/dry-run/samples'
import type { ExecutionContext } from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { duoGetAuthStatusTool } from '@/tools/duo/get_auth_status'
import { duoGetVerificationPushTool } from '@/tools/duo/get_verification_push'
import { duoSendPushTool } from '@/tools/duo/send_push'
import { readAuthOutcome, readPushOutcome } from '@/tools/duo/verification'
import { duoVerifyPasscodeTool } from '@/tools/duo/verify_passcode'
import { answerUnsentCall, unsentWriteFor } from '@/tools/side-effects'

// The dry-run sample reads real output declarations.
vi.unmock('@/tools/metadata-outputs')
vi.mock('@/lib/guardrails/mask-client', () => maskClientMock)

const AUTH = {
  accessToken: 'testtesttesttesttesttesttesttesttesttest',
  domain: 'api-xxxxxxxx.duosecurity.com',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
}
const PUSH = {
  ...AUTH,
  username: 'ana',
  factor: 'push' as const,
  device: 'auto',
  wait: true,
}

const PASSCODE = { ...AUTH, userId: 'DU1', factor: 'passcode' as const, passcode: '123456' }

const fetchMock = vi.fn()
const ok = (response: unknown) => Response.json({ stat: 'OK', response })
const calledPaths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)
const sentBody = (index: number) => JSON.parse(fetchMock.mock.calls[index][1].body)

function duoAnswers(preauth: unknown, auth: unknown) {
  fetchMock.mockImplementation(async (url: string) =>
    ok(new URL(url).pathname === '/auth/v2/preauth' ? preauth : auth)
  )
}

beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => fetchMock.mockReset())

describe('a Duo answer counts as verified', () => {
  it('only when Duo reports both an allow result and an allow status', () => {
    expect(readAuthOutcome({ result: 'allow', status: 'allow' }).verified).toBe(true)
  })

  it.each([
    ['a user in bypass mode', { result: 'allow', status: 'bypass' }],
    ['a status Duo has not documented', { result: 'allow', status: 'trusted_device' }],
    ['a missing status', { result: 'allow' }],
    ['a status of another type', { result: 'allow', status: true }],
    ['different casing', { result: 'ALLOW', status: 'ALLOW' }],
    ['a push still waiting', { result: 'waiting', status: 'pushed' }],
    ['an unfinished result with an allow status', { result: 'waiting', status: 'allow' }],
    ['a denial', { result: 'deny', status: 'deny' }],
    ['a contradictory denial', { result: 'deny', status: 'allow' }],
    ['a timeout', { result: 'deny', status: 'timeout' }],
    ['a fraud report', { result: 'deny', status: 'fraud' }],
    ['a locked-out user', { result: 'deny', status: 'locked_out' }],
    ['SMS passcodes being sent', { result: 'deny', status: 'sent' }],
    ['a result Duo has not documented', { result: 'skip', status: 'allow' }],
  ])('never for %s', (_name, data) => {
    expect(readAuthOutcome(data).verified).toBe(false)
  })

  it.each([{}, { status: 'allow' }, { result: true, status: 'allow' }])(
    'and an answer without a result is an error, not an outcome: %j',
    (data) => {
      expect(() => readAuthOutcome(data)).toThrow(/unexpected/i)
    }
  )
})

describe('a verification push counts as verified', () => {
  it('only when the same push was approved', () => {
    expect(readPushOutcome({ push_id: 'p1', result: 'approve' }, 'p1').verified).toBe(true)
  })

  it.each(['deny', 'fraud', 'waiting', 'allow', 'APPROVE', 'approved', 'bypass'])(
    'never for %s',
    (result) => {
      expect(readPushOutcome({ push_id: 'p1', result }, 'p1').verified).toBe(false)
    }
  )

  it.each([{ push_id: 'p2', result: 'approve' }, { result: 'approve' }, { push_id: 'p1' }])(
    'and an answer about another push, or with no result, is an error: %j',
    (data) => {
      expect(() => readPushOutcome(data, 'p1')).toThrow(/unexpected/i)
    }
  )
})

describe('confirmPerson', () => {
  it('verifies a person Duo asked and who approved', async () => {
    duoAnswers({ result: 'auth' }, { result: 'allow', status: 'allow' })
    expect(await confirmPerson(PUSH)).toMatchObject({ verified: true, prompted: true })
    expect(calledPaths()).toEqual(['/auth/v2/preauth', '/auth/v2/auth'])
  })

  /**
   * Duo lets some people in without asking them (bypass status, a policy that skips MFA). It may
   * then answer the authentication itself with allow/allow, so only the preauth tells them apart.
   */
  it.each(['allow', 'deny', 'enroll', 'something_new'])(
    'neither prompts nor verifies a person whose preauth answer is %s',
    async (result) => {
      duoAnswers({ result, status_msg: 'm' }, { result: 'allow', status: 'allow' })
      expect(await confirmPerson(PUSH)).toMatchObject({ verified: false, prompted: false })
      expect(calledPaths()).toEqual(['/auth/v2/preauth'])
    }
  )

  it('checks the same way before accepting a passcode', async () => {
    duoAnswers({ result: 'allow' }, { result: 'allow', status: 'allow' })
    expect(await checkPasscode(PASSCODE)).toMatchObject({ accepted: false, checked: false })
  })

  it('never calls an accepted passcode verified, since it may be a bypass code', async () => {
    duoAnswers({ result: 'auth' }, { result: 'allow', status: 'allow' })
    const outcome = await checkPasscode(PASSCODE)
    expect(outcome).toMatchObject({ accepted: true, checked: true })
    expect(outcome).not.toHaveProperty('verified')
  })

  it('does not verify a push it did not wait for', async () => {
    duoAnswers({ result: 'auth' }, { txid: 't1' })
    expect(await confirmPerson({ ...PUSH, wait: false })).toMatchObject({
      verified: false,
      result: 'waiting',
      txid: 't1',
    })
    expect(sentBody(1)).toMatchObject({ async: '1' })
  })

  it('reports a bypass that begins between the two calls as not verified', async () => {
    duoAnswers({ result: 'auth' }, { result: 'allow', status: 'bypass' })
    expect(await confirmPerson(PUSH)).toMatchObject({ verified: false })
  })

  it.each([
    ['a failure body', Response.json({ stat: 'FAIL', code: 40002, message: 'Invalid' })],
    [
      'an HTTP error carrying an approval',
      Response.json(
        { stat: 'OK', response: { result: 'allow', status: 'allow' } },
        { status: 500 }
      ),
    ],
    ['a body that is not JSON', new Response('<html>allow</html>')],
    ['a body without the envelope', Response.json({ result: 'allow', status: 'allow' })],
    ['a list', Response.json({ stat: 'OK', response: [{ result: 'allow', status: 'allow' }] })],
  ])('errors instead of verifying on %s', async (_name, response) => {
    fetchMock.mockResolvedValueOnce(ok({ result: 'auth' })).mockResolvedValueOnce(response)
    await expect(confirmPerson(PUSH)).rejects.toThrow()
  })

  it('does not send a push that would skip a Verified Duo Push policy', async () => {
    duoAnswers(
      { result: 'auth', txid: 'v1', verification_code: '867' },
      { result: 'allow', status: 'allow' }
    )
    expect(await confirmPerson(PUSH)).toMatchObject({ verified: false, prompted: false })
    expect(calledPaths()).toEqual(['/auth/v2/preauth'])
  })

  it('sends a Verified Duo Push with its transaction and returns the code to show', async () => {
    duoAnswers({ result: 'auth', txid: 'v1', verification_code: '867' }, { txid: 'v1' })
    expect(await confirmPerson({ ...PUSH, wait: false })).toMatchObject({
      verified: false,
      txid: 'v1',
      verificationCode: '867',
    })
    expect(sentBody(1)).toMatchObject({ async: '1', txid: 'v1' })
  })

  it.each([{}, { username: 'ana', userId: 'DU1' }])(
    'refuses to act unless exactly one person is named: %j',
    async (who) => {
      await expect(confirmPerson({ ...PUSH, username: undefined, ...who })).rejects.toThrow(
        /username or a user ID/
      )
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )
})

/** A dry run answers an unsent call with a sample whose booleans are all true. */
describe('a dry run, which asks nobody', () => {
  it.each([duoSendPushTool, duoGetAuthStatusTool, duoGetVerificationPushTool])(
    'never reports $id as verified',
    (tool) => {
      const params = { ...AUTH, txid: 't1', userId: 'DU1', pushId: 'p1' }
      expect(sampleToolOutput(tool.id, tool.dryRunOutput?.(params))).toHaveProperty(
        'verified',
        false
      )
    }
  )

  /** With PII redaction on, a failed redaction drops the echo and leaves only the sample. */
  it('never reports a push as verified when the redaction of its echo fails', async () => {
    maskClientMockFns.mockMaskPIIBatchViaHttp.mockRejectedValueOnce(new Error('Presidio down'))
    const params = { ...AUTH, username: 'ana', _context: { blockId: 'confirm' } }
    const policy = new WriteStubPolicy({ workflowId: 'wf-1' })
    const write = unsentWriteFor({
      toolId: duoSendPushTool.id,
      params,
      executionContext: {
        ...createExecutionContext({ workflowId: 'wf-1' }),
        sideEffects: policy,
        piiBlockOutputRedaction: { enabled: true, entityTypes: ['PERSON'], language: 'en' },
      } as ExecutionContext,
    })
    if (!write) throw new Error('The policy sent the write')

    const response = await answerUnsentCall(write, {
      params,
      registry: new ResolvedSecretTraceRegistry(),
      describe: () => ({ body: { username: 'ana' } }),
      echo: () => duoSendPushTool.dryRunOutput?.(AUTH) ?? {},
    })

    expect(response.output).toHaveProperty('verified', false)
  })

  it('never reports a passcode as accepted', () => {
    expect(
      sampleToolOutput(
        duoVerifyPasscodeTool.id,
        duoVerifyPasscodeTool.dryRunOutput?.({ ...AUTH, passcodeSecret: '1' })
      )
    ).toHaveProperty('accepted', false)
  })
})
