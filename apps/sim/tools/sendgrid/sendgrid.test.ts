import { describe, expect, it } from 'vitest'
import { prepareToolRequest } from '@/tools/request-transport'
import { sendGridAddContactTool } from '@/tools/sendgrid/add_contact'
import { sendGridAddContactsToListTool } from '@/tools/sendgrid/add_contacts_to_list'
import { sendGridCreateListTool } from '@/tools/sendgrid/create_list'
import { sendGridCreateTemplateTool } from '@/tools/sendgrid/create_template'
import { sendGridCreateTemplateVersionTool } from '@/tools/sendgrid/create_template_version'
import { sendGridSearchContactsTool } from '@/tools/sendgrid/search_contacts'
import type { ToolConfig } from '@/tools/types'

/** The JSON object SendGrid parses from the request the transport sends. */
function sentJson(tool: ToolConfig, params: Record<string, unknown>): unknown {
  const { body, headers } = prepareToolRequest(tool, { apiKey: 'SG.test', ...params })
  expect(headers.get('content-type')).toBe('application/json')
  expect(body).toBeTypeOf('string')
  return JSON.parse(body as string)
}

describe('SendGrid JSON requests', () => {
  it.each([
    {
      tool: sendGridAddContactTool,
      params: {
        email: 'ana@example.com',
        firstName: 'Ana',
        lastName: 'Lima',
        customFields: '{"e1_T":"Acme"}',
        listIds: 'list-1, list-2',
      },
      expected: {
        contacts: [
          {
            email: 'ana@example.com',
            first_name: 'Ana',
            last_name: 'Lima',
            custom_fields: { e1_T: 'Acme' },
          },
        ],
        list_ids: ['list-1', 'list-2'],
      },
    },
    {
      tool: sendGridAddContactsToListTool,
      params: { listId: 'list-1', contacts: '[{"email":"ana@example.com","first_name":"Ana"}]' },
      expected: {
        list_ids: ['list-1'],
        contacts: [{ email: 'ana@example.com', first_name: 'Ana' }],
      },
    },
    {
      tool: sendGridSearchContactsTool,
      params: { query: "email LIKE '%@example.com'" },
      expected: { query: "email LIKE '%@example.com'" },
    },
    {
      tool: sendGridCreateListTool,
      params: { name: 'Newsletter' },
      expected: { name: 'Newsletter' },
    },
    {
      tool: sendGridCreateTemplateTool,
      params: { name: 'Receipt' },
      expected: { name: 'Receipt', generation: 'dynamic' },
    },
    {
      tool: sendGridCreateTemplateVersionTool,
      params: {
        templateId: 'd-123',
        name: 'Spring',
        subject: 'Order {{order_id}} shipped',
        htmlContent: '<p>Hi {{name}}</p>',
        active: false,
      },
      expected: {
        name: 'Spring',
        subject: 'Order {{order_id}} shipped',
        active: 0,
        html_content: '<p>Hi {{name}}</p>',
      },
    },
  ])(
    '$tool.id sends its fields at the top level of the JSON body',
    ({ tool, params, expected }) => {
      expect(sentJson(tool, params)).toEqual(expected)
    }
  )

  it.each([
    ['blank entries in comma-separated text', 'list-1, , list-2,', ['list-1', 'list-2']],
    ['an array', ['list-1', ' list-2 '], ['list-1', 'list-2']],
    ['the JSON text of an array', '["list-1", "list-2"]', ['list-1', 'list-2']],
  ])('sends only real list IDs when they are given as %s', (_label, listIds, expected) => {
    const sent = sentJson(sendGridAddContactTool, { email: 'ana@example.com', listIds })
    expect(sent).toMatchObject({ list_ids: expected })
  })

  it('leaves list_ids out when every list ID is blank', () => {
    expect(
      sentJson(sendGridAddContactTool, { email: 'ana@example.com', listIds: ' , ' })
    ).not.toHaveProperty('list_ids')
  })

  it.each(['False', ' FALSE ', 'no', 'off', '0'])('sends active as 0 for %j', (active) => {
    const sent = sentJson(sendGridCreateTemplateVersionTool, {
      templateId: 'd-123',
      name: 'Spring',
      subject: 'Hi',
      plainContent: 'Hi',
      active,
    })
    expect(sent).toMatchObject({ active: 0 })
  })

  it.each([{}, { htmlContent: ' ', plainContent: '' }])(
    'refuses an active template version with no content, given %j',
    (content) => {
      const version = { templateId: 'd-123', name: 'Spring', subject: 'Hi', ...content }
      expect(() => sentJson(sendGridCreateTemplateVersionTool, version)).toThrow(
        'An active template version needs HTML or plain text content'
      )
      expect(
        sentJson(sendGridCreateTemplateVersionTool, { ...version, active: false })
      ).toMatchObject({ active: 0 })
    }
  )

  it('wraps a single contact object in a list', () => {
    const sent = sentJson(sendGridAddContactsToListTool, {
      listId: 'list-1',
      contacts: '{"email":"ana@example.com"}',
    })
    expect(sent).toMatchObject({ contacts: [{ email: 'ana@example.com' }] })
  })

  it.each([
    {
      name: 'customFields',
      tool: sendGridAddContactTool,
      params: { email: 'ana@example.com', customFields: '{bad' },
    },
    {
      name: 'contacts',
      tool: sendGridAddContactsToListTool,
      params: { listId: 'list-1', contacts: '[{bad' },
    },
  ])('names $name when it is not valid JSON', ({ name, tool, params }) => {
    expect(() => prepareToolRequest(tool, { apiKey: 'SG.test', ...params })).toThrow(
      `${name} must be valid JSON`
    )
  })
})
