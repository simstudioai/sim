/**
 * Search requests against real Postgres (SIM-1670). Failure modes: a request recorded twice; a retry
 * hidden by its first failure; an answer that ends twice, or whose refusal a later success replaces;
 * a cost callback that repeats, arrives out of order or arrives late; an outsider's call counted; an
 * answer left open for good; another organization's or an earlier period's requests in a report.
 */

import { db } from '@sim/db'
import {
  member,
  organization as organizationTable,
  organizationSearchRequest,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  closeAbandonedSearchAnswers,
  closeSearchAnswer,
  linkSearchAnswerCost,
  openSearchAnswer,
  recordSearchAnswerCost,
  recordSearchRequest,
} from '@/lib/billing/search-requests/record'
import { readSearchRequestGroups } from '@/lib/billing/search-requests/report'
import { trackSearchRequest } from '@/lib/billing/search-requests/track'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const HOUR_MS = 3_600_000
const userId = generateId()
const organizations: string[] = []

function organization() {
  const id = generateId()
  organizations.push(id)
  return id
}

async function answer(organizationId: string, startedAt = new Date()) {
  const id = generateId()
  const billingRequestId = generateId()
  await openSearchAnswer(id, { organizationId, userId, surface: 'web', startedAt })
  await linkSearchAnswerCost(id, billingRequestId)
  return { id, billingRequestId }
}

async function report(organizationId: string, start = new Date(Date.now() - 48 * HOUR_MS)) {
  const groups = await readSearchRequestGroups({
    organizationId,
    start,
    end: new Date(Date.now() + HOUR_MS),
    groupBy: 'type',
    limit: 50,
  })
  return Object.fromEntries(
    groups.map(({ key, cost, ...counts }) => [key, { ...counts, cost: Number(cost) }])
  )
}

beforeAll(async () => {
  await db.insert(user).values({
    id: userId,
    name: 'Search requests',
    email: `${userId}@example.com`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
})

afterAll(async () => {
  for (const id of organizations) {
    await db
      .delete(organizationSearchRequest)
      .where(eq(organizationSearchRequest.organizationId, id))
    await db.delete(organizationTable).where(eq(organizationTable.id, id))
  }
  await db.delete(user).where(eq(user.id, userId))
})

describe('search requests', () => {
  it('keeps one record of a request written twice, as it first ended', async () => {
    const organizationId = organization()
    const id = generateId()
    const request = {
      id,
      organizationId,
      userId,
      type: 'search',
      surface: 'web',
      startedAt: new Date(),
    } as const
    await recordSearchRequest({ ...request, outcome: 'success' })
    await recordSearchRequest({ ...request, outcome: 'error' })
    expect(await report(organizationId)).toMatchObject({ search: { requests: 1, succeeded: 1 } })
  })

  it('counts a search that failed and then succeeded on its retry as one success', async () => {
    const organizationId = organization()
    const id = generateId()
    const request = {
      id,
      organizationId,
      userId,
      type: 'search',
      surface: 'web',
      startedAt: new Date(),
    } as const
    await recordSearchRequest({ ...request, outcome: 'cancelled' })
    await recordSearchRequest({ ...request, outcome: 'success' })
    expect(await report(organizationId)).toMatchObject({ search: { requests: 1, succeeded: 1 } })
  })

  it('never lets a later success replace how an answer ended', async () => {
    const organizationId = organization()
    const { id } = await answer(organizationId)
    await closeSearchAnswer(id, 'refused')
    await recordSearchRequest({
      id,
      organizationId,
      userId,
      type: 'answer',
      surface: 'mcp',
      startedAt: new Date(),
      outcome: 'success',
    })
    expect(await report(organizationId)).toMatchObject({ answer: { requests: 1, succeeded: 0 } })
  })

  it('records a failed request only for a member of the organization', async () => {
    const organizationId = organization()
    const principal = { kind: 'session', userId, sessionId: generateId() } as const
    const request = { principal, organizationId, type: 'search', surface: 'web' } as const
    const fail = () =>
      trackSearchRequest(request, async () => {
        throw new OrchestrationError('forbidden', 'Not a member')
      })
    await expect(fail()).rejects.toThrow('Not a member')
    expect(await report(organizationId)).toEqual({})
    await db.insert(organizationTable).values({
      id: organizationId,
      name: 'Search requests',
      slug: organizationId,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db.insert(member).values({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
      createdAt: new Date(),
    })
    await expect(fail()).rejects.toThrow('Not a member')
    expect(await report(organizationId)).toMatchObject({ search: { requests: 1, succeeded: 0 } })
  })

  it('ends an answer whose process was lost, and leaves one that may still be written', async () => {
    const organizationId = organization()
    const lost = await answer(organizationId, new Date(Date.now() - 25 * HOUR_MS))
    const recent = await answer(organizationId, new Date(Date.now() - HOUR_MS))
    await closeAbandonedSearchAnswers()
    const rows = await db
      .select({ id: organizationSearchRequest.id, outcome: organizationSearchRequest.outcome })
      .from(organizationSearchRequest)
      .where(eq(organizationSearchRequest.organizationId, organizationId))
    expect(new Map(rows.map((row) => [row.id, row.outcome]))).toEqual(
      new Map([
        [lost.id, 'error'],
        [recent.id, 'pending'],
      ])
    )
  })

  it('ends an answer once and keeps its highest reported cost, even one that arrives late', async () => {
    const organizationId = organization()
    const { id, billingRequestId } = await answer(organizationId)
    await Promise.all(
      [0.03, 0.07, 0.05, 0.07].map((cost) => recordSearchAnswerCost(billingRequestId, cost))
    )
    expect(await report(organizationId)).toEqual({
      answer: { requests: 1, succeeded: 0, pending: 1, cost: 0.07 },
    })
    await closeSearchAnswer(id, 'success')
    await closeSearchAnswer(id, 'error')
    await recordSearchAnswerCost(billingRequestId, 0.5)
    expect(await report(organizationId)).toEqual({
      answer: { requests: 1, succeeded: 1, pending: 0, cost: 0.5 },
    })
  })

  it('reports only the organization and period asked for', async () => {
    const organizationId = organization()
    const search = (owner: string, hoursAgo: number) =>
      recordSearchRequest({
        organizationId: owner,
        userId,
        type: 'search',
        surface: 'mcp',
        startedAt: new Date(Date.now() - hoursAgo * HOUR_MS),
        outcome: 'success',
      })
    await search(organizationId, 1)
    await search(organizationId, 10)
    await search(organization(), 1)
    expect(await report(organizationId, new Date(Date.now() - 5 * HOUR_MS))).toMatchObject({
      search: { requests: 1 },
    })
  })
})
