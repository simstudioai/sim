/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { createMeetingClient } from '@/main/meetings/client'

describe('how a summary is coming along', () => {
  const ask = (answer: unknown) =>
    createMeetingClient({
      origin: () => 'https://sim.test',
      fetch: async () => Response.json(answer),
    }).readSummaryState({ organizationId: 'org-1', id: 'meeting-1' })
  const summary = { gist: 'Shipped.', body: '' }

  it.each([
    // Sim may not have heard of the stop yet.
    ['recording', null, 'waiting'],
    ['processing', null, 'waiting'],
    // One being written again still has the old page.
    ['processing', summary, 'waiting'],
    ['failed', null, 'failed'],
    ['ready', summary, 'written'],
    ['ready', null, 'none'],
  ])('takes a meeting that is %s with summary %j as %s', async (status, page, expected) => {
    expect(await ask({ meeting: { title: 'Launch', status, summary: page } })).toEqual({
      title: 'Launch',
      status: expected,
    })
  })

  it('asks again later when the answer makes no sense', async () => {
    await expect(ask({ meeting: { title: 'Launch', status: 'new' } })).rejects.toMatchObject({
      transient: true,
    })
  })
})
