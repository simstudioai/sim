import { describe, expect, it } from 'vitest'
import { MothershipStreamV1EventType } from '@/lib/mothership/generated/mothership-stream-v1'
import { parsePersistedStreamEventEnvelope } from '@/lib/mothership/request/session'
import { createEvent, eventToStreamEvent } from '@/lib/mothership/request/session/event'

describe('createEvent', () => {
  it('creates synthetic preview envelopes that round-trip to stream events', () => {
    const envelope = createEvent({
      streamId: 'stream-1',
      cursor: '2',
      seq: 2,
      requestId: 'req-1',
      type: MothershipStreamV1EventType.tool,
      payload: {
        previewPhase: 'file_preview_start',
        toolCallId: 'preview-1',
        toolName: 'prepare_file_edit',
      },
    })

    const parsed = parsePersistedStreamEventEnvelope(envelope)
    expect(parsed.ok).toBe(true)

    const streamEvent = eventToStreamEvent(envelope)
    expect(streamEvent).toEqual({
      type: MothershipStreamV1EventType.tool,
      seq: 2,
      payload: {
        previewPhase: 'file_preview_start',
        toolCallId: 'preview-1',
        toolName: 'prepare_file_edit',
      },
    })
  })
})
