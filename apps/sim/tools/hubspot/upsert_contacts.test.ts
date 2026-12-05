import { describe, expect, it } from 'vitest'
import { hubspotUpsertContactsTool } from '@/tools/hubspot/upsert_contacts'

function buildBody(contacts: unknown, idProperty?: string) {
  const body = hubspotUpsertContactsTool.request.body
  if (!body) throw new Error('missing body')
  return body({ accessToken: 'token', contacts, idProperty })
}

function transform(response: Response) {
  const transformResponse = hubspotUpsertContactsTool.transformResponse
  if (!transformResponse) throw new Error('missing transformResponse')
  return transformResponse(response)
}

const contact = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  properties: {},
  ...extra,
})

describe('HubSpot upsert contacts: input refused before any request', () => {
  it.each([
    ['invalid JSON', '[{', 'Invalid JSON for contacts'],
    ['an empty list', [], 'between 1 and 100 contacts (got 0)'],
    [
      'more than 100 contacts',
      Array.from({ length: 101 }, (_, i) => contact(`${i}@example.com`)),
      'between 1 and 100 contacts (got 101)',
    ],
    ['a null entry', [null], 'contacts[0] must be an object'],
    ['a missing id', [{ properties: {} }], 'contacts[0] is missing "id"'],
    ['an object id', [{ id: { a: 1 }, properties: {} }], 'contacts[0] is missing "id"'],
    ['missing properties', [{ id: 'ada@example.com' }], 'contacts[0] needs a "properties" object'],
    ['null properties', [{ id: 'ada@example.com', properties: null }], '"properties" object'],
    [
      'an object trace ID',
      [contact('ada@example.com', { objectWriteTraceId: { a: 1 } })],
      'objectWriteTraceId must be text or a number',
    ],
  ])('%s', (_case, contacts, message) => {
    expect(() => buildBody(contacts)).toThrow(message)
  })

  it('a contact named twice, comparing email without case but a custom property exactly', () => {
    const twice = [contact('Ada@Example.com'), contact('ada@example.com ')]
    expect(() => buildBody(twice)).toThrow('contacts[1] has the same email as contacts[0]')
    expect(() => buildBody(twice, 'customer_id')).not.toThrow()
    expect(() => buildBody([contact('C-1'), contact('C-1')], 'customer_id')).toThrow(
      'contacts[1] has the same customer_id as contacts[0]'
    )
  })

  it('trace IDs on only some contacts, or repeated', () => {
    const message = 'objectWriteTraceId must be set, and distinct, on every contact'
    expect(() =>
      buildBody([contact('a@example.com', { objectWriteTraceId: 'one' }), contact('b@example.com')])
    ).toThrow(message)
    expect(() =>
      buildBody([
        contact('a@example.com', { objectWriteTraceId: 'same' }),
        contact('b@example.com', { objectWriteTraceId: 'same' }),
      ])
    ).toThrow(message)
    expect(
      buildBody([
        contact('a@example.com', { objectWriteTraceId: 'one' }),
        contact('b@example.com', { objectWriteTraceId: 2 }),
      ])
    ).toMatchObject({
      inputs: [{ objectWriteTraceId: 'one' }, { objectWriteTraceId: '2' }],
    })
  })

  it('a property that contradicts the id, comparing email without case only', () => {
    const withEmail = (email: string) => [{ id: 'a@example.com', properties: { email } }]
    expect(() => buildBody(withEmail('z@example.com'))).toThrow('other than its "id"')
    expect(() => buildBody(withEmail(' A@Example.com '))).not.toThrow()
    const custom = (value: string) => [{ id: 'C-1', properties: { customer_id: value } }]
    expect(() => buildBody(custom('c-1'), 'customer_id')).toThrow('other than its "id"')
  })
})

describe('HubSpot upsert contacts: responses', () => {
  it('reports the contacts HubSpot rejected in a 207 partial failure', async () => {
    const error = {
      status: 'error',
      category: 'VALIDATION_ERROR',
      message: 'Email address not-an-email is invalid',
      context: { objectWriteTraceId: ['1'] },
    }

    const result = await transform(
      Response.json(
        { status: 'COMPLETE', results: [{ id: '101', new: true }], errors: [error], numErrors: 1 },
        { status: 207 }
      )
    )

    expect(result.output).toEqual({
      contacts: [{ id: '101', new: true }],
      errors: [error],
      numErrors: 1,
      success: false,
    })
  })

  it('counts errors itself when HubSpot omits numErrors or results, and rejects a non-object body', async () => {
    const partial = await transform(
      Response.json({ errors: [{ message: 'bad' }] }, { status: 207 })
    )
    expect(partial.output).toMatchObject({ contacts: [], numErrors: 1, success: false })
    await expect(transform(new Response('not json'))).rejects.toThrow('unreadable response')
  })
})

describe('HubSpot upsert contacts: dry run', () => {
  it('previews each write as a clean success without inventing whether it creates', () => {
    expect(
      hubspotUpsertContactsTool.dryRunOutput?.({
        accessToken: 'token',
        contacts: [{ id: 'ada@example.com', properties: { score: 7 } }],
      })
    ).toEqual({
      success: true,
      numErrors: 0,
      errors: [],
      contacts: [{ id: 'dry_run_contact_1', properties: { email: 'ada@example.com', score: '7' } }],
    })
  })
})
