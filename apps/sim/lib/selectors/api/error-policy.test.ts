import { describe, expect, it } from 'vitest'
import { v2SelectorErrorPolicy } from '@/lib/selectors/api/error-policy'
import { SelectorContextUnavailableError } from '@/lib/selectors/server/errors'

async function render(error: unknown) {
  const response = v2SelectorErrorPolicy.render(error)
  if (!response) throw new Error('the policy left the error unrendered')
  return { status: response.status, body: await response.json() }
}

describe('v2SelectorErrorPolicy', () => {
  it('tells the caller which context field to fix, so an agent does not retry the same request', async () => {
    const { status, body } = await render(
      new SelectorContextUnavailableError('context_field_not_allowed', ['teamId'])
    )

    expect(status).toBe(400)
    expect(body.error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Context unavailable: this selector does not accept these context fields: teamId',
      details: { reason: 'context_field_not_allowed', fields: ['teamId'] },
    })
  })

  it('keeps a refusal that carries no reason generic', async () => {
    const { body } = await render(new SelectorContextUnavailableError())

    expect(body.error.message).toBe('Context unavailable')
    expect(body.error.details).toBeUndefined()
  })
})
