/**
 * The Slack identity sweep against real PostgreSQL, with Slack's member list stubbed at the
 * client: each refresh replaces an organization's identities whole, survives a rate limit, keeps
 * the last good list when Slack fails, and clears them once the bot is disabled.
 */
import { db } from '@sim/db'
import {
  credential,
  organization,
  peopleSlackIdentity,
  peopleSlackSync,
  slackSearchInstallation,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

const { listMembers } = vi.hoisted(() => ({ listMembers: vi.fn() }))
vi.mock('@/lib/internal/slack/search-client', () => ({ listSlackSearchMembers: listMembers }))
vi.mock('@/lib/knowledge/application/slack-search/repository', () => ({
  loadSlackSearchCredential: async () => ({ botToken: 'xoxb-fixture' }),
}))

import { refreshDueSlackIdentities } from '@/lib/people/slack-identities'

const organizationId = generateId()
const userId = generateId()
const credentialId = generateId()
const installationId = generateId()
const teamId = `T${generateId().slice(0, 8)}`

const page = (
  members: { userId: string; email: string; timezone: string | null }[],
  next: string | null = null
) => ({
  rateLimited: false,
  members,
  next,
})

async function stored() {
  return db
    .select({
      email: peopleSlackIdentity.email,
      slackUserId: peopleSlackIdentity.slackUserId,
      timezone: peopleSlackIdentity.timezone,
    })
    .from(peopleSlackIdentity)
    .where(eq(peopleSlackIdentity.organizationId, organizationId))
    .orderBy(peopleSlackIdentity.email)
}

async function sweepNow() {
  await db
    .update(peopleSlackSync)
    .set({ nextRefreshAt: new Date(0) })
    .where(eq(peopleSlackSync.organizationId, organizationId))
  return refreshDueSlackIdentities()
}

beforeAll(async () => {
  await db.insert(user).values({
    id: userId,
    name: 'Slack fixture',
    email: `${userId}@example.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Slack fixture',
    createdAt: new Date(),
  })
  await db.insert(credential).values({
    id: credentialId,
    organizationId,
    type: 'service_account',
    providerId: 'slack',
    displayName: 'Slack fixture',
    createdBy: userId,
    encryptedServiceAccountKey: 'fixture-only',
  })
  await db.insert(slackSearchInstallation).values({
    id: installationId,
    organizationId,
    credentialId,
    appId: generateId(),
    teamId,
    teamName: 'Fixture',
    botUserId: 'UBOT',
    enabled: true,
    revision: 'revision',
    credentialVersion: 'version',
  })
})

beforeEach(() => listMembers.mockReset())

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, userId))
  vi.unstubAllEnvs()
})

it('stores every member of the bot workspace by email, across pages, dropping an invalid time zone', async () => {
  listMembers
    .mockResolvedValueOnce(
      page([{ userId: 'U1', email: 'one@example.test', timezone: 'America/New_York' }], 'cursor-2')
    )
    .mockResolvedValueOnce(
      page([{ userId: 'U2', email: 'two@example.test', timezone: 'Mars/Base' }])
    )
  await refreshDueSlackIdentities()
  expect(listMembers).toHaveBeenLastCalledWith(
    'xoxb-fixture',
    teamId,
    'cursor-2',
    expect.anything()
  )
  expect(await stored()).toEqual([
    { email: 'one@example.test', slackUserId: 'U1', timezone: 'America/New_York' },
    { email: 'two@example.test', slackUserId: 'U2', timezone: null },
  ])
  expect(await refreshDueSlackIdentities()).toEqual({ refreshed: 0 })
})

it('replaces the list whole on the next refresh, after waiting out a rate limit', async () => {
  listMembers
    .mockResolvedValueOnce({ rateLimited: true, retryAfterMs: 1_000 })
    .mockResolvedValueOnce(page([{ userId: 'U3', email: 'three@example.test', timezone: null }]))
  expect(await sweepNow()).toEqual({ refreshed: 1 })
  expect(await stored()).toEqual([
    { email: 'three@example.test', slackUserId: 'U3', timezone: null },
  ])
})

it('discards a refresh whose lease another sweep took over', async () => {
  listMembers.mockImplementationOnce(async () => {
    await db
      .update(peopleSlackSync)
      .set({ leaseToken: 'another-sweep' })
      .where(eq(peopleSlackSync.organizationId, organizationId))
    return page([{ userId: 'U4', email: 'four@example.test', timezone: null }])
  })
  expect(await sweepNow()).toEqual({ refreshed: 0 })
  expect(await stored()).toEqual([
    { email: 'three@example.test', slackUserId: 'U3', timezone: null },
  ])
})

it('discards a list read from a bot that was reconnected meanwhile', async () => {
  listMembers.mockImplementationOnce(async () => {
    await db
      .update(slackSearchInstallation)
      .set({ credentialVersion: 'reconnected' })
      .where(eq(slackSearchInstallation.id, installationId))
    return page([{ userId: 'U5', email: 'five@example.test', timezone: null }])
  })
  expect(await sweepNow()).toEqual({ refreshed: 0 })
  expect(await stored()).toEqual([
    { email: 'three@example.test', slackUserId: 'U3', timezone: null },
  ])
})

it('reads every enabled workspace, keeping a person found in both under each', async () => {
  const otherTeam = `T${generateId().slice(0, 8)}`
  const otherCredential = generateId()
  const otherInstallation = generateId()
  await db.insert(credential).values({
    id: otherCredential,
    organizationId,
    type: 'service_account',
    providerId: 'slack',
    displayName: 'Second Slack fixture',
    createdBy: userId,
    encryptedServiceAccountKey: 'fixture-only',
  })
  await db.insert(slackSearchInstallation).values({
    id: otherInstallation,
    organizationId,
    credentialId: otherCredential,
    appId: generateId(),
    teamId: otherTeam,
    teamName: 'Second fixture',
    botUserId: 'UBOT2',
    enabled: true,
    revision: 'revision',
    credentialVersion: 'version',
  })
  try {
    listMembers.mockImplementation(async (_token: string, team: string) =>
      team === otherTeam
        ? page([
            { userId: 'W3', email: 'three@example.test', timezone: null },
            { userId: 'W9', email: 'nine@example.test', timezone: 'Asia/Tokyo' },
          ])
        : page([{ userId: 'U3', email: 'three@example.test', timezone: null }])
    )
    expect(await sweepNow()).toEqual({ refreshed: 1 })
    const rows = await db
      .select({
        team: peopleSlackIdentity.slackTeamId,
        email: peopleSlackIdentity.email,
        slackUserId: peopleSlackIdentity.slackUserId,
      })
      .from(peopleSlackIdentity)
      .where(eq(peopleSlackIdentity.organizationId, organizationId))
    expect(rows).toEqual(
      expect.arrayContaining([
        { team: teamId, email: 'three@example.test', slackUserId: 'U3' },
        { team: otherTeam, email: 'three@example.test', slackUserId: 'W3' },
        { team: otherTeam, email: 'nine@example.test', slackUserId: 'W9' },
      ])
    )
    expect(rows).toHaveLength(3)
  } finally {
    await db
      .delete(slackSearchInstallation)
      .where(eq(slackSearchInstallation.id, otherInstallation))
    await db.delete(credential).where(eq(credential.id, otherCredential))
    listMembers.mockReset()
    listMembers.mockResolvedValueOnce(
      page([{ userId: 'U3', email: 'three@example.test', timezone: null }])
    )
    await sweepNow()
  }
})

it('keeps the last list and retries later when Slack fails', async () => {
  listMembers.mockRejectedValueOnce(new Error('Slack unavailable'))
  expect(await sweepNow()).toEqual({ refreshed: 0 })
  expect(await stored()).toHaveLength(1)
  const [state] = await db
    .select()
    .from(peopleSlackSync)
    .where(eq(peopleSlackSync.organizationId, organizationId))
  expect(state.lastError).toBe('Slack identities could not be refreshed')
  expect(state.nextRefreshAt.getTime()).toBeGreaterThan(Date.now() + 60 * 60_000)
})

it('clears the list once the Slack Search bot is disabled', async () => {
  await db
    .update(slackSearchInstallation)
    .set({ enabled: false })
    .where(eq(slackSearchInstallation.id, installationId))
  expect(await refreshDueSlackIdentities()).toEqual({ refreshed: 1 })
  expect(listMembers).not.toHaveBeenCalled()
  expect(await stored()).toEqual([])
  expect(
    await db
      .select()
      .from(peopleSlackSync)
      .where(eq(peopleSlackSync.organizationId, organizationId))
  ).toEqual([])
})
