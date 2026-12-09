import { describe, expect, it, vi } from 'vitest'
import { createStreamingExecution } from '@/providers/streaming-execution'

describe('createStreamingExecution', () => {
  const providerStartTime = 1_000
  const providerStartTimeISO = new Date(providerStartTime).toISOString()

  it('finalizes timing when the provider stream closes', async () => {
    const constructTime = 1_200
    const drainTime = 4_500
    const nowMock = vi.spyOn(Date, 'now').mockReturnValue(constructTime)

    const result = createStreamingExecution({
      model: 'no-finalize',
      providerStartTime,
      providerStartTimeISO,
      timing: {
        kind: 'accumulated',
        modelTime: 0,
        toolsTime: 0,
        firstResponseTime: 0,
        iterations: 1,
        timeSegments: [],
      },
      initialTokens: { input: 0, output: 0, total: 0 },
      initialCost: { input: 0, output: 0, total: 0 },
      createStream: ({ output }) => {
        output.content = 'no-timing-mutation'
        return new ReadableStream({
          start(controller) {
            controller.close()
          },
        })
      },
    })

    nowMock.mockReturnValue(drainTime)
    await result.stream.getReader().read()

    const timing = result.execution.output.providerTiming
    expect(timing?.endTime).toBe(new Date(drainTime).toISOString())
    expect(timing?.duration).toBe(drainTime - providerStartTime)
    expect(result.execution.metadata?.endTime).toBe(new Date(drainTime).toISOString())
    expect(result.execution.metadata?.duration).toBe(drainTime - providerStartTime)
    expect(result.execution.isStreaming).toBeUndefined()

    vi.restoreAllMocks()
  })

  it('finalizeTiming touches only top-level aggregate for accumulated timing', () => {
    const constructTime = 1_000
    const drainTime = 9_000
    const nowMock = vi.spyOn(Date, 'now').mockReturnValue(constructTime)

    const segment = { type: 'model' as const, name: 's', startTime: 1, endTime: 2, duration: 1 }

    const result = createStreamingExecution({
      model: 'm',
      providerStartTime,
      providerStartTimeISO,
      timing: {
        kind: 'accumulated',
        modelTime: 0,
        toolsTime: 0,
        firstResponseTime: 0,
        iterations: 1,
        timeSegments: [segment],
      },
      initialTokens: { input: 0, output: 0, total: 0 },
      initialCost: { input: 0, output: 0, total: 0 },
      createStream: ({ finalizeTiming }) => {
        nowMock.mockReturnValue(drainTime)
        finalizeTiming()
        return new ReadableStream()
      },
    })

    const timing = result.execution.output.providerTiming
    expect(timing?.endTime).toBe(new Date(drainTime).toISOString())
    expect(timing?.duration).toBe(drainTime - providerStartTime)
    expect(timing?.timeSegments?.[0]).toEqual({
      type: 'model',
      name: 's',
      startTime: 1,
      endTime: 2,
      duration: 1,
    })

    vi.restoreAllMocks()
  })

  it('propagates cancellation and finalizes timing', async () => {
    const constructTime = 1_100
    const cancelTime = 3_200
    const nowMock = vi.spyOn(Date, 'now').mockReturnValue(constructTime)
    const onCancel = vi.fn()

    const result = createStreamingExecution({
      model: 'cancel-model',
      providerStartTime,
      providerStartTimeISO,
      timing: { kind: 'simple', segmentName: 'cancel-model' },
      initialTokens: { input: 0, output: 0, total: 0 },
      initialCost: { input: 0, output: 0, total: 0 },
      createStream: () =>
        new ReadableStream({
          cancel: onCancel,
        }),
    })

    nowMock.mockReturnValue(cancelTime)
    await result.stream.cancel('consumer disconnected')

    expect(onCancel).toHaveBeenCalledWith('consumer disconnected')
    expect(result.execution.output.providerTiming?.duration).toBe(cancelTime - providerStartTime)
    expect(result.execution.metadata?.duration).toBe(cancelTime - providerStartTime)

    vi.restoreAllMocks()
  })
})
