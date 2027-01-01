import { describe, expect, it, vi } from 'vitest'
import { MothershipStreamV1EventType } from '@/lib/mothership/generated/mothership-stream-v1'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { handleRunEvent } from '@/lib/mothership/request/handlers/run'
import type { StreamEvent } from '@/lib/mothership/request/types'
import { StreamContinuityError } from '@/lib/mothership/request/worker/parser'

const { mockPersistAppliedSteer } = vi.hoisted(() => ({ mockPersistAppliedSteer: vi.fn() }))
vi.mock('@/lib/mothership/chat/steered-messages', () => ({
  persistAppliedSteer: mockPersistAppliedSteer,
}))

const applied = {
  type: MothershipStreamV1EventType.run,
  payload: { kind: 'steering_applied', steeringId: 'steer-1', eventSeq: 4, textOffset: 0 },
} as StreamEvent

describe('an applied steer on the stream that persists the run', () => {
  /**
   * The model already has the steer; a transcript write that fails (Redis or PostgreSQL down)
   * must make the stream reattach and replay the frame, not finish the turn without the message.
   */
  it('reattaches to replay the frame when the steer cannot be recorded', async () => {
    mockPersistAppliedSteer.mockRejectedValue(new Error('connection reset'))

    await expect(
      handleRunEvent(
        applied,
        createStreamingContext({ chatId: 'chat-1', messageId: 'stream-1' }),
        // double-cast-allowed: the run handler reads neither the execution context nor options
        {} as never,
        {}
      )
    ).rejects.toBeInstanceOf(StreamContinuityError)
    expect(mockPersistAppliedSteer).toHaveBeenCalledWith({
      chatId: 'chat-1',
      streamId: 'stream-1',
      steeringId: 'steer-1',
    })
  })
})
