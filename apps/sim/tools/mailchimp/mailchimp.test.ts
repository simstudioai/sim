/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { mailchimpAddMemberTagsTool } from '@/tools/mailchimp/add_member_tags'
import { mailchimpCreateBatchOperationTool } from '@/tools/mailchimp/create_batch_operation'
import { mailchimpGetMemberTool } from '@/tools/mailchimp/get_member'
import { mailchimpGetSegmentTool } from '@/tools/mailchimp/get_segment'
import { mailchimpRemoveMemberTagsTool } from '@/tools/mailchimp/remove_member_tags'
import { mailchimpSetCampaignContentTool } from '@/tools/mailchimp/set_campaign_content'
import { mailchimpUpdateAudienceTool } from '@/tools/mailchimp/update_audience'

const apiKey = 'abc123-us19'
const base = 'https://us19.api.mailchimp.com/3.0'
/** MD5 of "jane+news@example.com". */
const janeHash = '8caf13098f3fab452880dae284232834'

function urlOf<P>(tool: { request: { url: string | ((p: P) => string) } }, params: P): string {
  const { url } = tool.request
  return typeof url === 'function' ? url(params) : url
}

function bodyOf<P>(tool: { request: { body?: (p: P) => unknown } }, params: P): unknown {
  return tool.request.body?.(params)
}

describe('Mailchimp member addressing', () => {
  it('addresses a member by the MD5 of the lowercase email', () => {
    const url = urlOf(mailchimpGetMemberTool, {
      apiKey,
      listId: 'list1',
      subscriberEmail: ' Jane+News@Example.com ',
    })
    expect(url).toBe(`${base}/lists/list1/members/${janeHash}`)
  })

  it('rejects path separators and traversal in ids', () => {
    expect(() =>
      urlOf(mailchimpGetSegmentTool, { apiKey, listId: 'list1/../x', segmentId: '1' })
    ).toThrow(/path separator/)
    expect(() =>
      urlOf(mailchimpGetMemberTool, { apiKey, listId: 'list1', subscriberEmail: '..' })
    ).toThrow(/path traversal/)
  })
})

describe('Mailchimp request bodies', () => {
  it('gives tags without a status the status implied by the operation', () => {
    const params = { apiKey, listId: 'list1', subscriberEmail: janeHash, tags: 'VIP, Newsletter' }
    expect(bodyOf(mailchimpAddMemberTagsTool, params)).toEqual({
      tags: [
        { name: 'VIP', status: 'active' },
        { name: 'Newsletter', status: 'active' },
      ],
    })
    expect(bodyOf(mailchimpRemoveMemberTagsTool, { ...params, tags: '[{"name":"VIP"}]' })).toEqual({
      tags: [{ name: 'VIP', status: 'inactive' }],
    })
  })

  it('keeps numeric tag names and rejects input with no tag names', () => {
    const params = { apiKey, listId: 'list1', subscriberEmail: janeHash }
    expect(bodyOf(mailchimpAddMemberTagsTool, { ...params, tags: '2024' })).toEqual({
      tags: [{ name: '2024', status: 'active' }],
    })
    expect(bodyOf(mailchimpAddMemberTagsTool, { ...params, tags: '1e3' })).toEqual({
      tags: [{ name: '1e3', status: 'active' }],
    })
    expect(() =>
      bodyOf(mailchimpAddMemberTagsTool, { ...params, tags: '[{"name":"VIP"}' })
    ).toThrow()
    expect(() => bodyOf(mailchimpAddMemberTagsTool, { ...params, tags: '[]' })).toThrow()
    expect(() =>
      bodyOf(mailchimpAddMemberTagsTool, { ...params, tags: '[{"name":"VIP","status":"paused"}]' })
    ).toThrow()
  })

  it('serializes an object batch operation body to the JSON string Mailchimp requires', () => {
    const body = bodyOf(mailchimpCreateBatchOperationTool, {
      apiKey,
      operations: JSON.stringify([
        { method: 'POST', path: '/lists/list1/members', body: { email_address: 'a@b.co' } },
        { method: 'GET', path: '/lists', body: '{"x":1}' },
      ]),
    })
    expect(body).toEqual({
      operations: [
        { method: 'POST', path: '/lists/list1/members', body: '{"email_address":"a@b.co"}' },
        { method: 'GET', path: '/lists', body: '{"x":1}' },
      ],
    })
  })
})

describe('Mailchimp campaign and audience requests', () => {
  it('sends the template id as the integer the API requires', () => {
    expect(
      bodyOf(mailchimpSetCampaignContentTool, { apiKey, campaignId: 'camp-1', templateId: '42' })
    ).toMatchObject({ template: { id: 42 } })
    expect(() =>
      bodyOf(mailchimpSetCampaignContentTool, { apiKey, campaignId: 'camp-1', templateId: 'abc' })
    ).toThrow('templateId must be a positive integer')
  })

  it('leaves email_type_option unchanged when the stored value is null', () => {
    const body = bodyOf(mailchimpUpdateAudienceTool, {
      apiKey,
      listId: 'list1',
      emailTypeOption: null,
    })
    expect(body).not.toHaveProperty('email_type_option')
  })

  it('parses the update email type option like create and rejects other values', () => {
    const update = (emailTypeOption: string) =>
      bodyOf(mailchimpUpdateAudienceTool, { apiKey, listId: 'list1', emailTypeOption })
    expect(update(' True ')).toMatchObject({ email_type_option: true })
    expect(() => update('yes')).toThrow('emailTypeOption must be "true" or "false"')
  })
})
