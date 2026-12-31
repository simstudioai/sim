import { describe, expect, it, vi } from 'vitest'
import { answerWaitForUser, isWaitForUserAnswered } from '@/lib/mothership/tools/wait-for-user'

/** The confirm route's replies, in order; an Error is a request that never got an answer. */
function confirmReplies(...replies: Array<Record<string, unknown> | Error>) {
  const calls: unknown[] = []
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)))
    const reply = replies.shift()
    if (!reply || reply instanceof Error) throw reply ?? new Error('no reply')
    return Response.json({ toolCallId: 'wait', status: 'success', message: 'ok', ...reply })
  })
  return calls
}

describe('answerWaitForUser', () => {
  it('reports an answer the wait took, and keeps later messages from answering it again', async () => {
    confirmReplies({ success: true })

    expect(await answerWaitForUser('wait-taken', { answer: 'done' })).toBe(true)
    expect(isWaitForUserAnswered('wait-taken')).toBe(true)
  })

  it('reports an answer as not taken when the wait was already settled, so it is sent normally', async () => {
    confirmReplies({ success: true, alreadySettled: true })

    expect(
      await answerWaitForUser('wait-settled', { answer: 'message', message: 'Use my work account' })
    ).toBe(false)
  })

  it('sends a message normally when a retry cannot tell whether its lost first attempt landed', async () => {
    const calls = confirmReplies(new Error('connection reset'), {
      success: true,
      alreadySettled: true,
    })

    // The wait may have expired before the first attempt arrived: a repeat beats a lost message.
    expect(
      await answerWaitForUser('wait-retried', { answer: 'message', message: 'Use my work account' })
    ).toBe(false)
    expect(calls).toHaveLength(2)
  })

  it('leaves the wait open when the answer cannot be delivered', async () => {
    confirmReplies(new Error('offline'), new Error('offline'))

    await expect(answerWaitForUser('wait-offline', { answer: 'done' })).rejects.toThrow()
    expect(isWaitForUserAnswered('wait-offline')).toBe(false)
  })
})
