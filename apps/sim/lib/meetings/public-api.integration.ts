/**
 * The public meetings API against real PostgreSQL, through its route handlers and real key and token
 * authentication: who reads what, what a reader is never shown, and how pages hold together.
 */
import { db } from '@sim/db'
import {
  apiKey,
  meeting,
  meetingSegment,
  meetingShare,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  organization,
  organizationApiKey,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { call, type RouteCall } from '@/lib/api-key/__integration__/route-call'
import { generateOrganizationApiKey, hashApiKey } from '@/lib/api-key/crypto'
import { hashOAuthToken } from '@/lib/auth/oauth-access-token'
import { OAUTH_ACCESS_TOKEN_PREFIX } from '@/lib/auth/oauth-provider'
import { type MeetingOrganization, meetingOrganization } from '@/lib/meetings/reading.test-helpers'
import { encodeCursor } from '@/app/api/v2/lib/response'
import { GET as getRoute } from '@/app/api/v2/organizations/[organizationId]/meetings/[meetingId]/route'
import { GET as transcriptRoute } from '@/app/api/v2/organizations/[organizationId]/meetings/[meetingId]/transcript/route'
import { GET as listRoute } from '@/app/api/v2/organizations/[organizationId]/meetings/route'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

const { flags } = vi.hoisted(() => ({ flags: { meetings: true as boolean | null } }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  return {
    ...actual,
    isFeatureKnownEnabled: (...args: Parameters<typeof actual.isFeatureKnownEnabled>) =>
      args[0] === 'meetings'
        ? Promise.resolve(flags.meetings)
        : actual.isFeatureKnownEnabled(...args),
  }
})

interface Page {
  data: Record<string, unknown>[]
  nextCursor: string | null
}
interface Failure {
  error: { code: string; message: string; details?: { code?: string } }
}

const STARTED_AT = new Date('2026-06-01T09:00:00.000Z')
const INVITE = 'Dial-in code 4417'
const NOTES = 'Ask about the budget in private'

let org: MeetingOrganization
let otherOrg: MeetingOrganization
let owner: string
let reader: string
let colleague: string
let outsider: string
let meetingId: string

async function keyFor(userId: string, scopes: string[] | null = ['api:read']): Promise<string> {
  const key = `sk-sim-fixture-${generateId()}`
  await db.insert(apiKey).values({
    id: generateId(),
    userId,
    name: `Fixture ${generateId()}`,
    key,
    keyHash: hashApiKey(key),
    type: 'personal',
    access: 'read',
    scopes,
  })
  return key
}

async function tokenFor(
  userId: string,
  scopes: string[],
  resource: string | null = null
): Promise<string> {
  const clientId = generateId()
  const now = new Date()
  await db.insert(oauthClient).values({
    id: clientId,
    clientId,
    userId,
    name: 'Meetings fixture',
    public: true,
    tokenEndpointAuthMethod: 'none',
    grantTypes: ['authorization_code'],
    redirectUris: ['http://127.0.0.1/callback'],
  })
  await db
    .insert(oauthConsent)
    .values({ id: generateId(), clientId, userId, scopes, createdAt: now, updatedAt: now })
  const raw = generateId()
  await db.insert(oauthAccessToken).values({
    id: generateId(),
    token: hashOAuthToken(raw),
    clientId,
    userId,
    scopes,
    resource,
    createdAt: now,
    expiresAt: new Date(Date.now() + 3_600_000),
  })
  return `${OAUTH_ACCESS_TOKEN_PREFIX}${raw}`
}

const organizationPath = (organizationId = org.organizationId) =>
  `/api/v2/organizations/${organizationId}/meetings`
const list = (auth: RouteCall, query = '', organizationId = org.organizationId) =>
  call(listRoute, `${organizationPath(organizationId)}${query}`, {
    ...auth,
    params: { organizationId },
  })
const get = (auth: RouteCall, id = meetingId, organizationId = org.organizationId) =>
  call(getRoute, `${organizationPath(organizationId)}/${id}`, {
    ...auth,
    params: { organizationId, meetingId: id },
  })
const transcript = (
  auth: RouteCall,
  query = '',
  id = meetingId,
  organizationId = org.organizationId
) =>
  call(transcriptRoute, `${organizationPath(organizationId)}/${id}/transcript${query}`, {
    ...auth,
    params: { organizationId, meetingId: id },
  })

type Answer = Awaited<ReturnType<typeof call>>
const page = (answer: Answer): Page => {
  expect(answer.status, answer.text).toBe(200)
  return answer.body as Page
}
const meetingOf = (answer: Answer) => {
  expect(answer.status, answer.text).toBe(200)
  return (answer.body as { data: Record<string, unknown> }).data
}
const refusal = (answer: Answer) => {
  const { code, message, details } = (answer.body as Failure).error
  return { status: answer.status, code, message, cause: details?.code }
}
const titles = (answer: Answer) => page(answer).data.map(({ title }) => title)

/** Imported, since only an imported meeting has notes for now. */
const asImported = (id: string) =>
  db
    .update(meeting)
    .set({
      importSource: 'glean',
      importExternalId: id,
      recorderDeviceId: null,
      sttModel: null,
      lastHeartbeatAt: null,
    })
    .where(eq(meeting.id, id))

beforeEach(async () => {
  flags.meetings = true
  org = await meetingOrganization()
  otherOrg = await meetingOrganization()
  owner = await org.person()
  reader = await org.person()
  colleague = await org.person()
  outsider = await otherOrg.person()
  meetingId = await org.meeting(owner, {
    title: 'Planning',
    startedAt: STARTED_AT,
    lines: ['first', 'second', 'third'],
    summary: { gist: 'The plan changed.', body: '### Plan\n\n- It changed' },
    notes: NOTES,
    invite: INVITE,
    attendees: ['ada@example.test', 'bob@example.test'],
    sharedWith: [reader],
  })
})

afterEach(async () => {
  await org.cleanUp()
  await otherOrg.cleanUp()
})

describe('what each caller reads', () => {
  it('gives the owner and the person it is shared with the same meeting and transcript', async () => {
    for (const userId of [owner, reader]) {
      const key = await keyFor(userId)
      expect(page(await list({ key }))).toEqual({
        data: [
          {
            id: meetingId,
            title: 'Planning',
            status: 'ready',
            startedAt: '2026-06-01T09:00:00.000Z',
            endedAt: null,
            owner: { id: owner, name: `Person ${owner}` },
            gist: 'The plan changed.',
          },
        ],
        nextCursor: null,
      })
      expect(meetingOf(await get({ key }))).toEqual({
        id: meetingId,
        title: 'Planning',
        status: 'ready',
        startedAt: '2026-06-01T09:00:00.000Z',
        endedAt: null,
        timezone: 'UTC',
        owner: { id: owner, name: `Person ${owner}` },
        attendees: [
          { email: 'ada@example.test', name: null },
          { email: 'bob@example.test', name: null },
        ],
        gist: 'The plan changed.',
        summary: '### Plan\n\n- It changed',
        notes: userId === owner ? NOTES : null,
        transcriptAvailable: true,
        transcriptUnavailableReason: null,
        transcriptEndsAtMs: null,
      })
      const lines = page(await transcript({ key }))
      expect(lines.nextCursor).toBeNull()
      expect(lines.data.map(({ text }) => text)).toEqual(['first', 'second', 'third'])
      expect(lines.data[1]).toEqual({
        lineNumber: 1,
        kind: 'speech',
        source: 'others',
        speakerLabel: null,
        speakerName: null,
        text: 'second',
        startMs: 1_000,
        endMs: 1_500,
      })
    }
  })

  it('shows the notes to their owner only, and the invite to nobody', async () => {
    await asImported(meetingId)
    const mine = await get({ key: await keyFor(owner) })
    expect(meetingOf(mine).notes).toBe(NOTES)
    expect(mine.text).not.toContain(INVITE)
    const key = await keyFor(reader)
    for (const answer of [await get({ key }), await list({ key })]) {
      expect(answer.status).toBe(200)
      expect(answer.text).not.toContain(NOTES)
      expect(answer.text).not.toContain(INVITE)
    }
  })

  it('answers another member exactly as for a meeting that does not exist', async () => {
    const key = await keyFor(colleague)
    expect(page(await list({ key })).data).toEqual([])
    for (const read of [
      (id: string) => get({ key }, id),
      (id: string) => transcript({ key }, '', id),
    ]) {
      const hidden = refusal(await read(meetingId))
      expect(hidden).toEqual({ status: 404, code: 'NOT_FOUND', message: 'Meeting not found' })
      expect(hidden).toEqual(refusal(await read(generateId())))
    }
  })

  it('does not reach a meeting through another organization’s address, even one shared with them', async () => {
    await db.insert(meetingShare).values({ meetingId, userId: outsider })
    const key = await keyFor(outsider)
    const { organizationId } = otherOrg
    expect(page(await list({ key }, '', organizationId)).data).toEqual([])
    for (const answer of [
      await get({ key }, meetingId, organizationId),
      await transcript({ key }, '', meetingId, organizationId),
    ])
      expect(refusal(answer)).toMatchObject({ status: 404, message: 'Meeting not found' })
  })

  it('answers someone outside the organization, and someone removed from it, with 404', async () => {
    const removed = await keyFor(reader)
    page(await list({ key: removed }))
    await db
      .delete(member)
      .where(and(eq(member.userId, reader), eq(member.organizationId, org.organizationId)))
    for (const key of [await keyFor(outsider), removed])
      for (const answer of [await list({ key }), await get({ key }), await transcript({ key })])
        expect(refusal(answer)).toMatchObject({
          status: 404,
          message:
            'Organization not found for this account or key. Sign in with an account that belongs to the organization, or use one of its keys.',
        })
  })

  it('answers 404 for a deleted meeting, to its owner too', async () => {
    await db.update(meeting).set({ deletedAt: new Date() }).where(eq(meeting.id, meetingId))
    const key = await keyFor(owner)
    expect(page(await list({ key })).data).toEqual([])
    expect((await get({ key })).status).toBe(404)
    expect((await transcript({ key })).status).toBe(404)
  })
})

describe('which credentials are accepted', () => {
  const everywhere = async (auth: RouteCall) => [
    await list(auth),
    await get(auth),
    await transcript(auth),
  ]

  it('accepts an app granted the API, and refuses one without it or connected to Search', async () => {
    for (const answer of await everywhere({ bearer: await tokenFor(owner, ['api:read']) }))
      expect(answer.status, answer.text).toBe(200)
    for (const answer of await everywhere({ bearer: await tokenFor(owner, ['offline_access']) }))
      expect(refusal(answer)).toMatchObject({ status: 403, cause: 'INSUFFICIENT_SCOPE' })
    const searchApp = await tokenFor(owner, ['search:read'], getSearchMcpUrl(org.organizationId))
    for (const answer of await everywhere({ bearer: searchApp })) expect(answer.status).toBe(401)
  })

  it('accepts a personal key from before scopes', async () => {
    for (const answer of await everywhere({ key: await keyFor(owner, null) }))
      expect(answer.status, answer.text).toBe(200)
  })

  it('refuses a personal key limited to Search or the Assistant', async () => {
    for (const answer of await everywhere({
      key: await keyFor(owner, ['search:read', 'assistant:use']),
    }))
      expect(refusal(answer)).toMatchObject({ status: 403, cause: 'API_KEY_SCOPE_REQUIRED' })
  })

  it('refuses a workspace key, whoever created it', async () => {
    const workspaceId = generateId()
    const key = `sk-sim-fixture-${generateId()}`
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Meetings fixture',
      ownerId: owner,
      organizationId: org.organizationId,
      billedAccountUserId: owner,
    })
    await db.insert(apiKey).values({
      id: generateId(),
      userId: owner,
      createdBy: owner,
      workspaceId,
      name: 'Fixture',
      key,
      keyHash: hashApiKey(key),
      type: 'workspace',
    })
    try {
      for (const answer of await everywhere({ key }))
        expect(refusal(answer)).toMatchObject({
          status: 403,
          cause: 'PRINCIPAL_KIND_NOT_PERMITTED',
        })
    } finally {
      await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    }
  })

  it('refuses an organization key', async () => {
    const key = generateOrganizationApiKey()
    await db.insert(organizationApiKey).values({
      id: generateId(),
      organizationId: org.organizationId,
      name: 'Fixture',
      keyHash: hashApiKey(key),
      displayKey: 'sim_org_...',
      scopes: ['org-members:read'],
    })
    for (const answer of await everywhere({ key })) expect(answer.status).toBe(404)
  })

  it('tells meetings being off from not knowing whether they are', async () => {
    const key = await keyFor(owner)
    flags.meetings = false
    for (const answer of await everywhere({ key }))
      expect(refusal(answer)).toMatchObject({ status: 404, code: 'NOT_FOUND' })
    flags.meetings = null
    for (const answer of await everywhere({ key }))
      expect(refusal(answer)).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' })
  })
})

it('says where a transcript stopped at its size limit, to those who can read it', async () => {
  await db.update(meeting).set({ transcriptFullAtMs: 9_000 }).where(eq(meeting.id, meetingId))
  const key = await keyFor(reader)
  expect(meetingOf(await get({ key })).transcriptEndsAtMs).toBe(9_000)
  await db
    .update(organization)
    .set({ meetingSettings: { transcriptSharing: false } })
    .where(eq(organization.id, org.organizationId))
  expect(meetingOf(await get({ key })).transcriptEndsAtMs).toBeNull()
})

describe('a transcript that cannot be read', () => {
  const expectWithheld = async (userId: string, reason: string) => {
    const key = await keyFor(userId)
    expect(meetingOf(await get({ key }))).toMatchObject({
      summary: '### Plan\n\n- It changed',
      transcriptAvailable: false,
      transcriptUnavailableReason: reason,
      transcriptEndsAtMs: null,
    })
    const refused = await transcript({ key })
    expect(refusal(refused)).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      cause: 'TRANSCRIPT_UNAVAILABLE',
    })
    expect(refused.text).not.toContain('first')
  }

  it('is withheld from a reader, not the owner, while sharing transcripts is off', async () => {
    await db
      .update(organization)
      .set({ meetingSettings: { transcriptSharing: false } })
      .where(eq(organization.id, org.organizationId))
    await expectWithheld(reader, 'sharing_off')
    expect(page(await transcript({ key: await keyFor(owner) })).data).toHaveLength(3)
  })

  it('is withheld from everyone once retention has passed, before and after its lines go', async () => {
    await db
      .update(organization)
      .set({ dataRetentionSettings: { meetingTranscriptRetentionHours: 24 } })
      .where(eq(organization.id, org.organizationId))
    for (const userId of [owner, reader]) await expectWithheld(userId, 'retention')
    await db.delete(meetingSegment).where(eq(meetingSegment.meetingId, meetingId))
    await db
      .update(meeting)
      .set({ transcriptDeletedAt: new Date() })
      .where(eq(meeting.id, meetingId))
    await db
      .update(organization)
      .set({ dataRetentionSettings: null })
      .where(eq(organization.id, org.organizationId))
    for (const userId of [owner, reader]) await expectWithheld(userId, 'retention')
  })

  it('never existed for an imported meeting', async () => {
    await asImported(meetingId)
    await expectWithheld(owner, 'imported')
  })
})

describe('pages', () => {
  /** Follows `nextCursor` to the end, running `between` after each page. */
  async function walk(
    read: (query: string) => Promise<Answer>,
    limit: number,
    between: (pages: number) => Promise<unknown> = async () => {}
  ) {
    const rows: Record<string, unknown>[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      const current = page(await read(`limit=${limit}${query}`))
      expect(current.data.length).toBeLessThanOrEqual(limit)
      rows.push(...current.data)
      cursor = current.nextCursor
      await between(++pages)
    } while (cursor && pages < 20)
    return rows
  }

  it('walks meetings that started at the same moment once each, in both orders, as more arrive', async () => {
    const tied = [meetingId]
    for (let index = 0; index < 4; index++)
      tied.push(await org.meeting(owner, { title: `Tied ${index}`, startedAt: STARTED_AT }))
    const key = await keyFor(owner)
    for (const sortOrder of ['desc', 'asc']) {
      const rows = await walk(
        (query) => list({ key }, `?sortOrder=${sortOrder}&${query}`),
        2,
        // Ahead of the walk when newest comes first, so it belongs to no page still to come.
        (pages) =>
          sortOrder === 'desc' && pages === 1
            ? org.meeting(owner, { startedAt: new Date('2026-06-02T09:00:00.000Z') })
            : Promise.resolve()
      )
      const ids = rows.map(({ id }) => id).filter((id) => tied.includes(String(id)))
      expect(ids).toEqual(sortOrder === 'desc' ? [...tied].sort().reverse() : [...tied].sort())
    }
  })

  it('lists owned and shared meetings together or apart', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 5, day))
    await org.meeting(reader, { title: 'Mine', startedAt: at(3) })
    await org.meeting(colleague, { title: 'Not mine', startedAt: at(4) })
    const key = await keyFor(reader)
    expect(titles(await list({ key }))).toEqual(['Mine', 'Planning'])
    expect(titles(await list({ key }, '?sortOrder=asc'))).toEqual(['Planning', 'Mine'])
    expect(titles(await list({ key }, '?view=mine'))).toEqual(['Mine'])
    expect(titles(await list({ key }, '?view=shared'))).toEqual(['Planning'])
    expect((await list({ key }, '?view=deleted')).status).toBe(400)
  })

  it('walks a transcript once each, in order, with the lines that arrive meanwhile', async () => {
    const key = await keyFor(reader)
    const rows = await walk(
      (query) => transcript({ key }, `?${query}`),
      2,
      (pages) => (pages === 1 ? org.say(meetingId, ['fourth', 'fifth'], 3) : Promise.resolve())
    )
    expect(rows.map(({ lineNumber }) => lineNumber)).toEqual([0, 1, 2, 3, 4])
  })

  it('refuses a cursor from another list, sort, view or meeting', async () => {
    const other = await org.meeting(owner, { lines: ['a', 'b'] })
    const key = await keyFor(owner)
    const listCursor = page(await list({ key }, '?limit=1')).nextCursor
    const lineCursor = page(await transcript({ key }, '?limit=1')).nextCursor
    if (!listCursor || !lineCursor) throw new Error('Expected a second page')
    for (const answer of [
      await list({ key }, `?view=mine&cursor=${listCursor}`),
      await list({ key }, `?sortOrder=asc&cursor=${listCursor}`),
      await list({ key }, `?cursor=${lineCursor}`),
      await transcript({ key }, `?cursor=${listCursor}`),
      await transcript({ key }, `?cursor=${lineCursor}`, other),
    ])
      expect(refusal(answer)).toMatchObject({ status: 400, code: 'BAD_REQUEST' })
  })

  it('answers 400 for a cursor with the right stamps and impossible positions', async () => {
    await org.meeting(owner)
    const key = await keyFor(owner)
    const forge = (cursor: string | null, keys: unknown[]) =>
      encodeURIComponent(
        encodeCursor({
          ...JSON.parse(Buffer.from(cursor ?? '', 'base64').toString()),
          keys,
        })
      )
    const listCursor = page(await list({ key }, '?limit=1')).nextCursor
    const lineCursor = page(await transcript({ key }, '?limit=1')).nextCursor
    for (const keys of [[1.5], [-1], [1e12], ['1'], [null], [], [1, 2]]) {
      const answer = await transcript({ key }, `?cursor=${forge(lineCursor, keys)}`)
      expect(answer.status, JSON.stringify(keys)).toBe(400)
    }
    for (const keys of [['2026-02-30T00:00:00.000000Z', 'x'], ['soon', 'x'], [1, 'x'], ['x']]) {
      const answer = await list({ key }, `?cursor=${forge(listCursor, keys)}`)
      expect(answer.status, JSON.stringify(keys)).toBe(400)
    }
    for (const query of ['?cursor=nonsense', '?limit=0', '?limit=1.5', '?afterSeq=1'])
      for (const answer of [await list({ key }, query), await transcript({ key }, query)])
        expect(answer.status, query).toBe(400)
    expect((await get({ key }, 'not-a-meeting')).status).toBe(400)
  })
})
