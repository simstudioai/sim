import { describe, expect, it } from 'vitest'
import { ZendeskV2Block } from '@/blocks/blocks/zendesk'
import { zendeskAddTicketCommentTool } from '@/tools/zendesk/add_ticket_comment'
import { zendeskAddTicketTagsTool } from '@/tools/zendesk/add_ticket_tags'
import { zendeskCreateOrUpdateUserTool } from '@/tools/zendesk/create_or_update_user'
import { zendeskMergeTicketsTool } from '@/tools/zendesk/merge_tickets'

/** The params a canvas run sends: the mapper's result over the block's raw saved values. */
const canvasParams = (saved: Record<string, unknown>) => ({
  subdomain: 'acme',
  ...saved,
  ...ZendeskV2Block.tools.config?.params?.(saved),
})

describe('Zendesk block', () => {
  it('keeps a new comment internal when Update Ticket was left on public reply', () => {
    const params = canvasParams({
      operation: 'add_ticket_comment',
      ticketId: '1',
      commentBody: 'For agents',
      comment: 'Old reply',
      commentPublic: 'true',
    })
    expect(zendeskAddTicketCommentTool.request.body?.(params as never)).toEqual({
      ticket: { comment: { body: 'For agents', public: false } },
    })
  })

  it('keeps a merge comment public unless an internal note is chosen', () => {
    const merge = { operation: 'merge_tickets', targetTicketId: '1', sourceTicketIds: '2' }
    const visibility = (targetCommentPublic: string) =>
      zendeskMergeTicketsTool.request.body?.(
        canvasParams({ ...merge, targetComment: 'Merged', targetCommentPublic }) as never
      )
    expect(visibility('')).toMatchObject({ target_comment_is_public: true })
    expect(visibility('false')).toMatchObject({ target_comment_is_public: false })
    expect(() => visibility('internal')).toThrow('targetCommentPublic')
  })

  it('keeps a merge comment internal when a direct caller sends "false" as text', () => {
    expect(
      zendeskMergeTicketsTool.request.body?.({
        targetTicketId: '1',
        sourceTicketIds: '2',
        targetComment: 'For agents',
        targetCommentPublic: 'false',
      } as never)
    ).toMatchObject({ target_comment_is_public: false })
  })

  it('refuses an object where comment or tag text belongs', () => {
    expect(() =>
      zendeskAddTicketCommentTool.request.body?.({ commentBody: { text: 'Hi' } } as never)
    ).toThrow('commentBody')
    for (const ticketTags of [{ name: 'vip' }, [{ name: 'vip' }]]) {
      expect(() => zendeskAddTicketTagsTool.request.body?.({ ticketTags } as never)).toThrow(
        'ticketTags'
      )
    }
  })

  it('ignores values other operations left behind when creating or updating a user', () => {
    const params = canvasParams({
      operation: 'create_or_update_user',
      name: 'Ann',
      upsertEmail: 'ann@example.com',
      userEmail: 'stale@example.com',
      externalId: 'stale',
      customFields: '{"123":"ticket value"}',
    })
    expect(zendeskCreateOrUpdateUserTool.request.body?.(params as never)).toEqual({
      user: { name: 'Ann', email: 'ann@example.com' },
    })
  })
})
