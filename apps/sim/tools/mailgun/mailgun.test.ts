import { describe, expect, it } from 'vitest'
import { mailgunAddListMemberTool } from '@/tools/mailgun/add_list_member'
import { mailgunCreateMailingListTool } from '@/tools/mailgun/create_mailing_list'
import { mailgunSendMessageTool } from '@/tools/mailgun/send_message'
import { prepareToolRequest } from '@/tools/request-transport'
import type { ToolConfig } from '@/tools/types'

/** The fields a form parser reads from the request the transport sends, in order. */
function sentFields(tool: ToolConfig, params: Record<string, unknown>): [string, string][] {
  const { body, headers } = prepareToolRequest(tool, { apiKey: 'key', ...params })
  expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded')
  expect(body).toBeTypeOf('string')
  return [...new URLSearchParams(body)]
}

describe('Mailgun form requests', () => {
  it('sends every message field, one o:tag per tag, with reserved and non-ASCII text intact', () => {
    expect(
      sentFields(mailgunSendMessageTool, {
        domain: 'mg.example.com',
        from: 'Zoë <zoe+news@mg.example.com>',
        to: 'a@example.com, b@example.com',
        subject: '50% off & más = 日本語 🎉',
        text: 'line one\nline two',
        html: '<a href="https://example.com/?a=1&b=2">Grüße</a>',
        cc: 'cc@example.com',
        bcc: 'bcc@example.com',
        tags: 'welcome, spring sale',
      })
    ).toEqual([
      ['from', 'Zoë <zoe+news@mg.example.com>'],
      ['to', 'a@example.com, b@example.com'],
      ['subject', '50% off & más = 日本語 🎉'],
      ['text', 'line one\nline two'],
      ['html', '<a href="https://example.com/?a=1&b=2">Grüße</a>'],
      ['cc', 'cc@example.com'],
      ['bcc', 'bcc@example.com'],
      ['o:tag', 'welcome'],
      ['o:tag', 'spring sale'],
    ])
  })

  it('leaves out optional message fields that are empty, including blank tags', () => {
    expect(
      sentFields(mailgunSendMessageTool, {
        domain: 'mg.example.com',
        from: 'a@mg.example.com',
        to: 'b@example.com',
        subject: 'Hi',
        text: 'Hello',
        html: '',
        cc: '',
        tags: 'welcome, ,',
      })
    ).toEqual([
      ['from', 'a@mg.example.com'],
      ['to', 'b@example.com'],
      ['subject', 'Hi'],
      ['text', 'Hello'],
      ['o:tag', 'welcome'],
    ])
  })

  it('sends the mailing list fields under the names Mailgun reads', () => {
    expect(
      sentFields(mailgunCreateMailingListTool, {
        address: 'news@mg.example.com',
        name: 'Newsletter',
        description: 'Weekly news & tips',
        accessLevel: 'members',
      })
    ).toEqual([
      ['address', 'news@mg.example.com'],
      ['name', 'Newsletter'],
      ['description', 'Weekly news & tips'],
      ['access_level', 'members'],
    ])
  })

  it('sends member variables as the JSON string it was given', () => {
    expect(
      sentFields(mailgunAddListMemberTool, {
        listAddress: 'news@mg.example.com',
        address: 'alice@example.com',
        name: 'Alice',
        vars: '{"city":"São Paulo","age":27}',
        subscribed: false,
      })
    ).toEqual([
      ['address', 'alice@example.com'],
      ['name', 'Alice'],
      ['vars', '{"city":"São Paulo","age":27}'],
      ['subscribed', 'no'],
    ])
  })

  it.each([
    ['false', [['subscribed', 'no']]],
    ['true', [['subscribed', 'yes']]],
    [null, []],
  ])('reads subscribed given directly as %j', (subscribed, expected) => {
    const fields = sentFields(mailgunAddListMemberTool, {
      listAddress: 'news@mg.example.com',
      address: 'alice@example.com',
      subscribed,
    })
    expect(fields.filter(([name]) => name === 'subscribed')).toEqual(expected)
  })
})
