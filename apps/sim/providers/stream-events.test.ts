import { describe, expect, it } from 'vitest'
import {
  type AgentStreamEvent,
  createAgentEventReadableStream,
  isAgentStreamEvent,
} from '@/providers/stream-events'

describe('stream-events contract', () => {
  describe('isAgentStreamEvent', () => {
    it('rejects malformed events', () => {
      expect(isAgentStreamEvent(null)).toBe(false)
      expect(isAgentStreamEvent({ type: 'error', message: 'x' })).toBe(false)
      expect(isAgentStreamEvent({ type: 'text_delta' })).toBe(false)
      expect(isAgentStreamEvent({ type: 'text_delta', text: 'x', turn: 'other' })).toBe(false)
      // turn_end classifies a settled turn — 'pending' is not a valid classification.
      expect(isAgentStreamEvent({ type: 'turn_end', turn: 'pending' })).toBe(false)
      expect(isAgentStreamEvent({ type: 'turn_end' })).toBe(false)
      expect(isAgentStreamEvent({ type: 'tool_call_start', id: 't1' })).toBe(false)
      expect(
        isAgentStreamEvent({ type: 'tool_call_end', id: 't1', name: 'search', status: 'ok' })
      ).toBe(false)
    })
  })

  describe('createAgentEventReadableStream', () => {
    it('errors when an invalid object is yielded', async () => {
      async function* bad() {
        yield { type: 'text_delta', text: 'ok' } as AgentStreamEvent
        yield { type: 'nope' } as unknown as AgentStreamEvent
      }

      const stream = createAgentEventReadableStream(bad())
      const reader = stream.getReader()

      await expect(reader.read()).resolves.toMatchObject({
        done: false,
        value: { type: 'text_delta', text: 'ok' },
      })
      await expect(reader.read()).rejects.toThrow(/Invalid AgentStreamEvent/)
    })
  })
})
