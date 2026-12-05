import { describe, expect, it } from 'vitest'
import { hubspotUpsertContactsTool } from '@/tools/hubspot/upsert_contacts'

function buildBody(contacts: unknown, idProperty?: string) {
  const body = hubspotUpsertContactsTool.request.body
  if (!body) throw new Error('missing body')
  return body({ accessToken: 'token', contacts, idProperty })
}

describe('HubSpot upsert contacts', () => {
  it('matches by email by default and parses JSON string input', () => {
    expect(
      buildBody('[{"id":" ada@example.com ","properties":"{\\"firstname\\":\\"Ada\\"}"}]')
    ).toEqual({
      inputs: [{ idProperty: 'email', id: 'ada@example.com', properties: { firstname: 'Ada' } }],
    })
  })

  it.each([
    ['invalid JSON', '[{', 'Invalid JSON for contacts'],
    ['an empty array', [], 'between 1 and 100'],
    [
      'more than 100 contacts',
      Array.from({ length: 101 }, (_, i) => ({ id: `${i}@example.com`, properties: {} })),
      'between 1 and 100',
    ],
    ['a contact without an id', [{ properties: {} }], 'contacts[0] is missing "id"'],
    ['a blank id', [{ id: ' ', properties: {} }], 'contacts[0] is missing "id"'],
    [
      'a contact without properties',
      [{ id: 'ada@example.com' }],
      'contacts[0] needs a "properties" object',
    ],
  ])('rejects %s before calling HubSpot', (_case, contacts, message) => {
    expect(() => buildBody(contacts)).toThrow(message)
  })

  it('reports the contacts HubSpot rejected in a 207 partial failure', async () => {
    const transform = hubspotUpsertContactsTool.transformResponse
    if (!transform) throw new Error('missing transformResponse')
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

  it('previews each write in a dry run without inventing whether it creates', () => {
    expect(
      hubspotUpsertContactsTool.dryRunOutput?.({
        accessToken: 'token',
        contacts: [{ id: 'ada@example.com', properties: { score: 7 } }],
      })
    ).toEqual({
      contacts: [{ id: 'dry_run_contact_1', properties: { email: 'ada@example.com', score: '7' } }],
    })
  })
})
