import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { sentMetricData } = vi.hoisted(() => ({
  sentMetricData: [] as Array<{
    MetricName?: string
    Dimensions?: Array<{ Name?: string; Value?: string }>
  }>,
}))

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@aws-sdk/client-cloudwatch', () => ({
  StandardUnit: { Count: 'Count', None: 'None', Milliseconds: 'Milliseconds' },
  PutMetricDataCommand: class {
    constructor(readonly input: { MetricData: typeof sentMetricData }) {}
  },
  CloudWatchClient: class {
    async send(command: { input: { MetricData: typeof sentMetricData } }) {
      sentMetricData.push(...command.input.MetricData)
    }
  },
}))

import { FalAccountRefusedError, runFalQueue } from '@/lib/media/falai'
import { flushHostedKeyMetrics } from '@/lib/monitoring/metrics'

function stubFalSubmit(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse(body, status))
  )
}

async function failedHostedKeyDimensions(): Promise<Array<Record<string, string | undefined>>> {
  await flushHostedKeyMetrics()
  return sentMetricData
    .filter((datum) => datum.MetricName === 'Failed')
    .map((datum) => Object.fromEntries((datum.Dimensions ?? []).map((d) => [d.Name, d.Value])))
}

describe('a fal submit the hosted account refuses', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setEnvFlags({ isHosted: true })
    sentMetricData.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
    resetEnvFlagsMock()
  })

  it.each([
    [403, { detail: 'User is locked. Reason: Exhausted balance.' }, 'FALAI_API_KEY_2'],
    [401, { detail: 'Invalid API key' }, 'FALAI_API_KEY_3'],
  ])(
    'records a hosted-key auth failure against the refused key for a %i',
    async (status, body, key) => {
      stubFalSubmit(status, body)

      await expect(
        runFalQueue('fal-ai/model', {}, 'key', {
          tool: 'generate_audio',
          envVarName: key,
        })
      ).rejects.toThrow(FalAccountRefusedError)

      expect(await failedHostedKeyDimensions()).toEqual([
        expect.objectContaining({
          Provider: 'falai',
          Tool: 'generate_audio',
          Key: key,
          Reason: 'auth',
        }),
      ])
    }
  )

  it.each([
    ['rejects the request input', 422, { detail: [{ msg: 'field required' }] }],
    ['forbids only the endpoint called', 403, { detail: 'Forbidden' }],
  ])('records nothing when fal %s', async (_case, status, body) => {
    stubFalSubmit(status, body)

    await expect(
      runFalQueue('fal-ai/model', {}, 'key', {
        tool: 'generate_video',
        envVarName: 'FALAI_API_KEY_1',
      })
    ).rejects.toThrow(`Fal.ai API error: ${status}`)

    expect(await failedHostedKeyDimensions()).toEqual([])
  })
})
