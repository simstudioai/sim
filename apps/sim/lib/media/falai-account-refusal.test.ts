import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

const LOCKED_BODY = { detail: 'User is locked. Reason: Exhausted balance.' }
const ACCEPTED_BODY = {
  request_id: 'req-1',
  status_url: 'https://queue.fal.run/fal-ai/model/requests/req-1/status',
}

/** fal answers every submit with `status`/`body` until the returned `fal` is changed. */
function stubFalSubmit(status: number, body: unknown) {
  const submits: string[] = []
  const fal = { status, body }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') {
        submits.push(String((init.headers as Record<string, string>).Authorization))
        return jsonResponse(fal.body, fal.status)
      }
      return jsonResponse({ status: 'IN_PROGRESS' })
    })
  )
  return { submits, fal }
}

describe('a fal submit the configured account refuses', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
    vi.resetModules()
    setEnvFlags({ isHosted: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    resetEnvFlagsMock()
  })

  it.each([401, 402, 403])(
    'fails a %i as Sim-side and not retryable, without the account text',
    async (status) => {
      stubFalSubmit(status, LOCKED_BODY)
      const { runFalQueue, FalAccountRefusedError } = await import('@/lib/media/falai')

      const failure = runFalQueue('fal-ai/model', {}, 'key', {
        tool: 'generate_video',
        envVarName: 'FALAI_API_KEY_1',
      })

      await expect(failure).rejects.toBeInstanceOf(FalAccountRefusedError)
      await expect(failure).rejects.toThrow(/Video generation is temporarily unavailable/)
      await expect(failure).rejects.toThrow(/Sim's side/)
      await expect(failure).rejects.toThrow(/retrying will not help/i)
      await expect(failure).rejects.not.toThrow(/Exhausted balance/)
    }
  )

  it('logs the refusal at error level with the provider text kept in metadata', async () => {
    stubFalSubmit(403, LOCKED_BODY)
    const { runFalQueue } = await import('@/lib/media/falai')
    const logger = getMockLogger('FalMediaClient')

    await runFalQueue('fal-ai/model', {}, 'key', {
      tool: 'generate_audio',
      envVarName: 'FALAI_API_KEY_2',
    }).catch(() => undefined)

    expect(logger.error).toHaveBeenCalledWith(
      'Fal.ai refused the configured API key',
      expect.objectContaining({
        provider: 'falai',
        tool: 'generate_audio',
        key: 'FALAI_API_KEY_2',
        status: 403,
        detail: expect.stringContaining('Exhausted balance'),
      })
    )
  })

  it('names the deployment, not Sim, when the key is a self-hosted one', async () => {
    setEnvFlags({ isHosted: false })
    stubFalSubmit(403, LOCKED_BODY)
    const { runFalQueue } = await import('@/lib/media/falai')

    const failure = runFalQueue('fal-ai/model', {}, 'key', {
      tool: 'generate_audio',
      envVarName: 'FALAI_API_KEY',
    })

    await expect(failure).rejects.toThrow(/Audio generation is unavailable/)
    await expect(failure).rejects.toThrow(/configured for this deployment/)
    await expect(failure).rejects.not.toThrow(/Sim's side/)
  })

  it('refuses again without calling fal while the refused key cools down', async () => {
    const { submits } = stubFalSubmit(403, LOCKED_BODY)
    const { runFalQueue, FalAccountRefusedError } = await import('@/lib/media/falai')
    const keyUse = { tool: 'generate_video', envVarName: 'FALAI_API_KEY_1' } as const

    await expect(runFalQueue('fal-ai/model', {}, 'key', keyUse)).rejects.toThrow()
    await expect(runFalQueue('fal-ai/model', {}, 'key', keyUse)).rejects.toBeInstanceOf(
      FalAccountRefusedError
    )

    expect(submits).toHaveLength(1)
  })

  it('submits again once the cooldown passes, so a topped-up account recovers', async () => {
    const { submits, fal } = stubFalSubmit(403, LOCKED_BODY)
    const { runFalQueue } = await import('@/lib/media/falai')
    const keyUse = { tool: 'generate_video', envVarName: 'FALAI_API_KEY_1' } as const
    await expect(runFalQueue('fal-ai/model', {}, 'key', keyUse)).rejects.toThrow()

    fal.status = 200
    fal.body = ACCEPTED_BODY
    await vi.advanceTimersByTimeAsync(60_001)
    const caller = new AbortController()
    const generation = runFalQueue('fal-ai/model', {}, 'key', keyUse, caller.signal)
    const settled = generation.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    caller.abort()
    await settled

    expect(submits).toHaveLength(2)
  })

  it('keeps submitting on another key in the pool while one cools down', async () => {
    const { submits } = stubFalSubmit(403, LOCKED_BODY)
    const { runFalQueue } = await import('@/lib/media/falai')

    await expect(
      runFalQueue('fal-ai/model', {}, 'key-1', { tool: 'generate_video', envVarName: 'K1' })
    ).rejects.toThrow()
    await expect(
      runFalQueue('fal-ai/model', {}, 'key-2', { tool: 'generate_video', envVarName: 'K2' })
    ).rejects.toThrow()

    expect(submits).toEqual(['Key key-1', 'Key key-2'])
  })

  it('passes an input rejection through as-is and never cools down for it', async () => {
    const { submits } = stubFalSubmit(422, { detail: [{ msg: 'field required' }] })
    const { runFalQueue, FalAccountRefusedError } = await import('@/lib/media/falai')
    const keyUse = { tool: 'generate_video', envVarName: 'FALAI_API_KEY_1' } as const

    const failure = runFalQueue('fal-ai/model', {}, 'key', keyUse)
    await expect(failure).rejects.not.toBeInstanceOf(FalAccountRefusedError)
    await expect(failure).rejects.toThrow('field required')
    await expect(runFalQueue('fal-ai/model', {}, 'key', keyUse)).rejects.toThrow()

    expect(submits).toHaveLength(2)
  })
})
