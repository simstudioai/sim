import type { Session } from 'electron'
import { describe, expect, it } from 'vitest'
import { readWorkspaceOrganizationId } from '@/main/meetings/organizations'

const answering = (answer: () => Promise<Response>) => ({ fetch: answer }) as unknown as Session
const read = (session: Session) =>
  readWorkspaceOrganizationId(session, 'https://sim.test', 'workspace-1')

describe('the organization a workspace belongs to', () => {
  it('is that of a workspace the person is in', async () => {
    const context = { hostOrganizationId: 'org-1', viewer: { isHostOrganizationMember: true } }
    expect(await read(answering(async () => Response.json(context)))).toBe('org-1')
  })

  it.each([
    [
      'is not in its organization',
      () => Response.json({ hostOrganizationId: 'org-1', viewer: {} }),
    ],
    ['may not see it', () => Response.json({ error: 'Forbidden' }, { status: 403 })],
  ])('is none when the person %s', async (_why, answer) => {
    expect(await read(answering(async () => answer()))).toBeNull()
  })

  it.each([
    ['Sim cannot be reached', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['Sim fails', async () => Response.json({ error: 'Down' }, { status: 503 })],
  ])('cannot be known when %s, rather than taken to be none', async (_why, answer) => {
    await expect(read(answering(answer))).rejects.toThrow()
  })
})
