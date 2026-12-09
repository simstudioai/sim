import { describe, expect, it } from 'vitest'
import { DEFAULT_MAX_ERROR_BODY_BYTES } from '@/lib/core/utils/stream-limits'
import { instagramGetConversationMessagesTool } from '@/tools/instagram/get_conversation_messages'
import { INSTAGRAM_RESPONSE_MAX_BYTES } from '@/tools/instagram/utils'

describe('instagramGetConversationMessagesTool', () => {
  it('applies limit and cursor to the nested messages connection', () => {
    const buildUrl = instagramGetConversationMessagesTool.request.url
    if (typeof buildUrl !== 'function') throw new Error('Expected a dynamic request URL')

    const url = new URL(
      buildUrl({
        accessToken: 'token',
        conversationId: ' conversation-1 ',
        limit: 7,
        after: ' cursor-2 ',
      })
    )

    expect(url.pathname.startsWith('/v25.0/')).toBe(true)
    expect(url.pathname.endsWith('/conversation-1')).toBe(true)
    expect(url.searchParams.get('fields')).toBe(
      'messages.limit(7).after(cursor-2){id,created_time,is_unsupported}'
    )
  })

  it('rejects oversized Graph response bodies', async () => {
    const transform = instagramGetConversationMessagesTool.transformResponse
    if (!transform) throw new Error('Expected a response transform')

    await expect(
      transform(
        Response.json({
          messages: { data: [] },
          padding: 'x'.repeat(INSTAGRAM_RESPONSE_MAX_BYTES + 1),
        }),
        { accessToken: 'token', conversationId: 'conversation-1' }
      )
    ).rejects.toThrow(
      `Instagram conversation messages response exceeds maximum size of ${INSTAGRAM_RESPONSE_MAX_BYTES} bytes`
    )
  })

  it('caps Graph error bodies at the shared error-response limit', async () => {
    const result = await instagramGetConversationMessagesTool.transformResponse?.(
      Response.json(
        { error: { message: 'x'.repeat(DEFAULT_MAX_ERROR_BODY_BYTES + 1) } },
        { status: 400, statusText: 'Bad Request' }
      ),
      { accessToken: 'token', conversationId: 'conversation-1' }
    )

    expect(result?.error).toBe('Bad Request')
  })
})
