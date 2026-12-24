/**
 * Which accounts the assistant's crawler is bound to, on real PostgreSQL: taking them in, opting one
 * out, losing one, what a reader may open, refreshing one document, and what the assistant's own
 * reads say.
 */
import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceItem,
  assistantSourceObservation,
  copilotChats,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_FORCE_HOSTED: 'true',
    COPILOT_API_KEY: 'fixture',
    ASSISTANT_DOCUMENT_MEMORY: 'true',
  })
})
const service = vi.hoisted(() => ({ url: '' }))
/** The organization that blocks personal connections, as its default permission group can. */
const personal = vi.hoisted(() => ({ blocks: undefined as string | undefined }))
vi.mock('@/lib/permission-groups/resolve.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/permission-groups/resolve.server')>()
  const { DEFAULT_PERMISSION_GROUP_CONFIG } = await import('@/lib/permission-groups/fields')
  return {
    ...actual,
    getUserPermissionConfigForOrganization: async (
      ...args: Parameters<typeof actual.getUserPermissionConfigForOrganization>
    ) =>
      args[0] === personal.blocks
        ? { ...DEFAULT_PERMISSION_GROUP_CONFIG, disablePersonalCredentials: true }
        : actual.getUserPermissionConfigForOrganization(...args),
  }
})
vi.mock('@/lib/mothership/server/agent-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/server/agent-url')>()),
  getMothershipBaseURL: async () => service.url,
}))
vi.mock('@/lib/credentials/managed-oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/credentials/managed-oauth')>()),
  resolveManagedOAuthToken: async ({ credentialId }: { credentialId: string }) => ({
    accessToken: credentialId,
    refreshed: false,
  }),
}))
vi.mock('@/executor/utils/credential-token', () => ({
  resolveExecutorCredentialToken: async ({ credentialId }: { credentialId: string }) => ({
    accessToken: credentialId,
    credentialType: 'managed_oauth',
  }),
}))
vi.mock('@/lib/core/rate-limiter/provider-capacity', () => ({
  acquireProviderCapacity: async () => ({ settle: async () => 0 }),
}))
vi.mock('@/lib/mothership/sources/dispatch', () => ({
  dispatchAccessSync: async () => {},
}))

import { clearAtlassianCloudIdCache } from '@/lib/atlassian/discovery'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { TOPOLOGY_ONLY_PROVIDERS } from '@/lib/mothership/generated/memory-sources'
import { listDueAccounts } from '@/lib/mothership/sources/access-sync'
import {
  bindEligibleAccounts,
  clearObservations,
  credentialToken,
  sweepAccounts,
} from '@/lib/mothership/sources/accounts'
import { listSourceAccounts, setSourceAccount } from '@/lib/mothership/sources/application/accounts'
import { FakeConfluence } from '@/lib/mothership/sources/confluence.test-helpers'
import { enqueueSourceDelivery } from '@/lib/mothership/sources/delivery'
import { SOURCE_DELIVERY_EVENT } from '@/lib/mothership/sources/delivery-event'
import { FakeDrive } from '@/lib/mothership/sources/drive.test-helpers'
import {
  addOrganization,
  addPerson,
  bind,
  type Bound,
  connect,
  deliverEvents,
  FakeMemory,
  FakeProviders,
  forgetEverything,
  interceptNetwork,
  items,
  list,
  type Person,
  refresh,
  removeFixtures,
} from '@/lib/mothership/sources/fixtures.test-helpers'
import { makeItemReadAgain, recordNodes } from '@/lib/mothership/sources/items'
import { FakeLinear } from '@/lib/mothership/sources/linear.test-helpers'
import { SOURCE_PROVIDERS } from '@/lib/mothership/sources/providers'
import { recordSourceRead } from '@/lib/mothership/sources/read-hook'
import { SOURCE_READ_TOOLS } from '@/lib/mothership/sources/read-tools'
import { resolveReaderTokens } from '@/lib/mothership/sources/reader-tokens'
import { FakeSlack, slackTime } from '@/lib/mothership/sources/slack.test-helpers'
import { executeRefreshSource } from '@/lib/mothership/tools/handlers/refresh-source'
import { executeTool } from '@/tools'
import { tools } from '@/tools/registry'

const DAY_MS = 24 * 60 * 60_000
const memory = new FakeMemory()
let providers: FakeProviders
let slack: FakeSlack
let linear: FakeLinear
let drive: FakeDrive
let confluence: FakeConfluence
let organizationId: string
let ada: Person
let grace: Person

beforeAll(async () => {
  service.url = await memory.start()
  interceptNetwork(service.url, () => providers)
})
afterAll(async () => {
  vi.restoreAllMocks()
  await memory.stop()
  await removeFixtures()
})
afterEach(() => expect(memory.invalid).toEqual([]))
beforeEach(async () => {
  await forgetEverything()
  memory.reset()
  providers = new FakeProviders()
  slack = new FakeSlack(providers)
  linear = new FakeLinear(providers)
  drive = new FakeDrive(providers)
  confluence = new FakeConfluence(providers)
  organizationId = await addOrganization()
  memory.organizationId = organizationId
  ada = await addPerson(organizationId)
  grace = await addPerson(organizationId)
})

const accountsOf = async (person: Person) =>
  (
    await listSourceAccounts.execute({
      principal: createSessionPrincipal({ userId: person.userId }),
      input: { organizationId },
    })
  ).accounts
/** The sweep's binding, for this suite's organization only, as a flag targeted at it would. */
const bindNew = async () => {
  const flags = await import('@/lib/core/config/feature-flags')
  const only = vi
    .spyOn(flags, 'isFeatureKnownEnabled')
    .mockImplementation(async (_flag, context) => context?.orgId === organizationId)
  try {
    return await bindEligibleAccounts(Date.now() + 60_000)
  } finally {
    only.mockRestore()
  }
}
const choose = (person: Person, credentialId: string, isCrawled: boolean) =>
  setSourceAccount.execute({
    principal: createSessionPrincipal({ userId: person.userId }),
    input: { organizationId, credentialId, isCrawled },
  })
const bound = async (credentialId: string): Promise<Bound> => {
  const [row] = await db
    .select()
    .from(assistantSourceAccount)
    .where(eq(assistantSourceAccount.credentialId, credentialId))
  return { accountId: row.id, credentialId, token: row.accountToken }
}
const observations = () => db.select().from(assistantSourceObservation)

describe('the accounts the crawler is bound to', () => {
  it('are every account each member connects, until its owner, and only its owner, opts it out', async () => {
    const credentialId = await connect(ada, 'slack')
    const theirs = await connect(grace, 'slack')
    slack.add({ id: 'C1', name: 'general' })
    await expect(choose(grace, credentialId, false)).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(await accountsOf(ada)).toEqual([
      expect.objectContaining({ credentialId, provider: 'slack', isCrawled: true }),
    ])
    expect(await bindNew()).toBe(2)
    /** The memory knows whose the account is before it holds anything found with it. */
    await deliverEvents()
    const account = await bound(credentialId)
    expect([...memory.accounts.keys()].sort()).toEqual(
      [account.token, (await bound(theirs)).token]
        .map((token) => `${organizationId}|${token}`)
        .sort()
    )
    expect(memory.placesOf(account.token)).toEqual([])
    await list(account)
    expect(memory.placesOf(account.token)).toEqual(['#general'])
    expect(await bindNew()).toBe(0)
  })

  it('takes in the accounts of someone who joins later, and none of an organization with it off', async () => {
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const elsewhere = await addOrganization()
    await connect(await addPerson(elsewhere), 'linear')
    expect(await bindNew()).toBe(0)
    const late = await addPerson(organizationId)
    const credentialId = await connect(late, 'linear')
    expect(await bindNew()).toBe(1)
    const account = await bound(credentialId)
    await list(account)
    expect(memory.placesOf(account.token)).toEqual(['Engineering'])
  })

  it('stay opted out through sweeps and a reconnect, until their owner turns crawling back on', async () => {
    const first = await connect(ada, 'linear', null, 'ada-at-linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await bindNew()
    const { token } = await bound(first)
    await list(await bound(first))
    await refresh()
    expect(Object.keys(memory.readableBy(token))).toHaveLength(1)

    await choose(ada, first, false)
    await deliverEvents()
    await sweepAccounts(Date.now() + 60_000)
    await refresh()
    expect(memory.readableBy(token)).toEqual({})
    expect(memory.placesOf(token)).toEqual([])
    /** Due or not, it is not listed. */
    await db
      .update(assistantSourceAccount)
      .set({ nextSyncAt: new Date(0) })
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    expect(await listDueAccounts(10, 10)).toEqual([])
    await list(await bound(first))
    expect(memory.placesOf(token)).toEqual([])

    /** Reconnected, the same account comes back through a new connection. */
    await db.delete(credential).where(eq(credential.id, first))
    await sweepAccounts(Date.now() + 60_000)
    const again = await connect(ada, 'linear', null, 'ada-at-linear')
    expect(await bindNew()).toBe(0)
    expect(await bindNew()).toBe(0)
    expect(await accountsOf(ada)).toEqual([
      expect.objectContaining({ credentialId: again, isCrawled: false }),
    ])
    expect(memory.readableBy(token)).toEqual({})

    await choose(ada, again, true)
    await list(await bound(again))
    await refresh()
    await refresh()
    expect(Object.values(memory.readableBy(token))).toEqual([expect.stringContaining('Hello')])
    expect(await accountsOf(ada)).toEqual([
      expect.objectContaining({ credentialId: again, isCrawled: true }),
    ])
  })

  it('is one account however many members reach it, turned back on only by the member it is crawled through', async () => {
    const mine = await connect(ada, 'linear', null, 'one-account')
    const theirs = await connect(grace, 'linear', null, 'one-account')
    await choose(ada, mine, true)
    await choose(ada, mine, false)
    await deliverEvents()
    await expect(choose(grace, theirs, true)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await accountsOf(grace)).toEqual([expect.objectContaining({ isCrawled: false })])
    await choose(ada, mine, true)
    /** Grace turning it off stops it, and it stays Ada's, crawled through Ada's connection. */
    await choose(grace, theirs, false)
    expect(
      await db
        .select()
        .from(assistantSourceAccount)
        .where(eq(assistantSourceAccount.organizationId, organizationId))
    ).toEqual([
      expect.objectContaining({ status: 'opted_out', userId: ada.userId, credentialId: mine }),
    ])
  })

  it('passes to another member who reaches it once its owner no longer does', async () => {
    const mine = await connect(ada, 'linear', null, 'one-account')
    const theirs = await connect(grace, 'linear', null, 'one-account')
    await choose(ada, mine, true)
    await choose(grace, theirs, false)
    await deliverEvents()
    await db.delete(member).where(eq(member.userId, ada.userId))
    await choose(grace, theirs, true)
    expect(
      await db
        .select()
        .from(assistantSourceAccount)
        .where(eq(assistantSourceAccount.organizationId, organizationId))
    ).toEqual([
      expect.objectContaining({ status: 'active', userId: grace.userId, credentialId: theirs }),
    ])
  })

  it('waits only for withdrawals of its own organization', async () => {
    const elsewhere = await addOrganization()
    const theirs = await connect(await addPerson(elsewhere), 'linear', null, 'in-two-places')
    await enqueueOutboxEvent(db, SOURCE_DELIVERY_EVENT, {
      kind: 'forget',
      organizationId: elsewhere,
      provider: 'linear',
      accountToken: await credentialToken(theirs),
      observedAt: new Date().toISOString(),
    })
    await connect(ada, 'linear', null, 'in-two-places')
    expect(await bindNew()).toBe(1)
  })

  it('is not paused by a listing that lost its claim on it', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    /** One refusal short of what a connection is given before it waits to be reconnected. */
    await db
      .update(assistantSourceAccount)
      .set({ failureCount: 2 })
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    /** Another worker takes the account over, and this one's connection is then refused. */
    linear.refuse = async () => {
      linear.refuse = undefined
      await db
        .update(assistantSourceAccount)
        .set({ leaseToken: 'another-worker', leaseExpiresAt: new Date(Date.now() + 60_000) })
        .where(eq(assistantSourceAccount.organizationId, organizationId))
      return Response.json({ errors: [{ message: 'Authentication required' }] }, { status: 401 })
    }
    await list(mine)
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    expect(row.status).toBe('active')
    const forgets = await db
      .select()
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload} ->> 'kind' = 'forget'`)
    expect(forgets).toEqual([])
  })

  it('stays opted out when opted out while it is being listed', async () => {
    const credentialId = await connect(ada, 'slack')
    slack.add({ id: 'C1', name: 'general' })
    await bindNew()
    const account = await bound(credentialId)
    await deliverEvents()
    slack.refuse = async () => {
      slack.refuse = undefined
      await choose(ada, credentialId, false)
      return undefined
    }
    await list(account)
    await deliverEvents()
    expect(
      await db
        .select()
        .from(assistantSourceAccount)
        .where(eq(assistantSourceAccount.organizationId, organizationId))
    ).toEqual([expect.objectContaining({ status: 'opted_out' })])
    expect(memory.placesOf(account.token)).toEqual([])
  })

  it('takes nothing from a listing whose connection is reconnected as another account as it runs', async () => {
    const credentialId = await connect(ada, 'slack')
    slack.add({ id: 'C1', name: 'general' })
    await bindNew()
    const account = await bound(credentialId)
    await deliverEvents()
    slack.refuse = async () => {
      slack.refuse = undefined
      await db
        .update(credential)
        .set({ providerSubjectId: 'U-someone-else' })
        .where(eq(credential.id, credentialId))
      return undefined
    }
    await list(account)
    await deliverEvents()
    expect(await observations()).toEqual([])
    expect(memory.placesOf(account.token)).toEqual([])
  })

  it('is not taken in while it needs reconnecting, nor through a connection that cannot list it', async () => {
    const stale = await connect(ada, 'linear')
    await db
      .update(credential)
      .set({ managedOauthStatus: 'needs_reauth' })
      .where(eq(credential.id, stale))
    const unscoped = await connect(grace, 'slack')
    await db
      .update(credential)
      .set({ grantedScopes: ['chat:write'] })
      .where(eq(credential.id, unscoped))
    expect(await bindNew()).toBe(0)
    expect(await accountsOf(grace)).toEqual([
      expect.objectContaining({ credentialId: unscoped, needsReconnect: true }),
    ])
    expect(
      await db
        .select()
        .from(assistantSourceAccount)
        .where(eq(assistantSourceAccount.organizationId, organizationId))
    ).toEqual([])
  })

  it('is taken in again after a reconnect only once what was found with it before is taken back', async () => {
    const first = await connect(ada, 'linear', null, 'ada-at-linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    await bindNew()
    const { token } = await bound(first)
    await list(await bound(first))
    expect(memory.placesOf(token)).toEqual(['Engineering'])
    /** Disconnected while the memory is away, so its withdrawal waits. */
    memory.status = 503
    await db.delete(credential).where(eq(credential.id, first))
    await sweepAccounts(Date.now() + 60_000)
    await deliverEvents()
    await sweepAccounts(Date.now() + 60_000)
    await connect(ada, 'linear', null, 'ada-at-linear')
    expect(await bindNew()).toBe(0)
    memory.status = 200
    await deliverEvents()
    expect(memory.placesOf(token)).toEqual([])
    expect(await bindNew()).toBe(1)
  })

  it('needs a connection that can read channels', async () => {
    const credentialId = await connect(ada, 'slack')
    await db
      .update(credential)
      .set({ grantedScopes: ['chat:write'] })
      .where(eq(credential.id, credentialId))
    await expect(choose(ada, credentialId, true)).rejects.toMatchObject({
      code: 'conflict',
    })
  })

  it.each([
    'opts out',
    'leaves the organization',
    'disconnects the account',
    'is deleted',
  ] as const)('takes back everything when its owner %s, and nobody else loses any', async (how) => {
    const mine = await connect(ada, 'linear')
    await choose(ada, mine, true)
    const theirs = await bind(grace, 'linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addTeam({ id: 'mine', name: 'Mine', members: [mine] })
    linear.addIssue({ team: 'eng', title: 'For everyone' })
    linear.addIssue({ team: 'mine', title: 'Only mine' })
    const account = await bound(mine)
    await list(account, theirs)
    await refresh()
    expect(Object.keys(memory.readableBy(account.token))).toHaveLength(2)

    if (how === 'opts out') await choose(ada, mine, false)
    else if (how === 'leaves the organization')
      await db.delete(member).where(eq(member.userId, ada.userId))
    else if (how === 'disconnects the account')
      await db.delete(credential).where(eq(credential.id, mine))
    else await db.delete(user).where(eq(user.id, ada.userId))
    await sweepAccounts(Date.now() + 60_000)
    await deliverEvents()
    await refresh()

    expect(memory.readableBy(account.token)).toEqual({})
    expect(memory.placesOf(account.token)).toEqual([])
    expect(memory.documents.size).toBe(1)
    expect(Object.values(memory.readableBy(theirs.token))).toEqual([
      expect.stringContaining('For everyone'),
    ])
    /** An opt-out is kept, so that the account is not taken in again. */
    expect(
      await db
        .select()
        .from(assistantSourceAccount)
        .where(eq(assistantSourceAccount.organizationId, organizationId))
    ).toHaveLength(how === 'opts out' ? 2 : 1)
  })

  it('takes back every account of a kind the organization turns off', async () => {
    const accounts = [await bind(ada, 'linear'), await bind(grace, 'linear')]
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await list(...accounts)
    await refresh()
    expect(memory.documents.size).toBe(1)
    await db
      .update(credentialGroup)
      .set({
        options: sql`(SELECT jsonb_agg(option || '{"status":"disabled"}')
          FROM jsonb_array_elements(${credentialGroup.options}) AS option)`,
      })
      .where(eq(credentialGroup.organizationId, organizationId))
    await sweepAccounts(Date.now() + 60_000)
    await deliverEvents()
    await refresh()
    expect(memory.documents.size).toBe(0)
    for (const { token } of accounts) expect(memory.placesOf(token)).toEqual([])
  })

  it('is not given back by a document read after it was taken back', async () => {
    const credentials = [await connect(ada, 'confluence'), await connect(grace, 'confluence')]
    await choose(ada, credentials[0], true)
    await choose(grace, credentials[1], true)
    const accounts = [await bound(credentials[0]), await bound(credentials[1])]
    for (const id of ['x', 'y']) confluence.add({ id, readers: credentials })
    /** Grace opts out while the first of the two is read, before the second is. */
    confluence.refuse = async ({ url }) => {
      if (!/\/pages\/[xy]$/.test(url.pathname)) return undefined
      confluence.refuse = undefined
      await choose(grace, credentials[1], false)
      await deliverEvents()
      return undefined
    }
    await list(...accounts)
    await refresh()
    expect(memory.readableBy(accounts[1].token)).toEqual({})
    expect(Object.keys(memory.readableBy(accounts[0].token))).toEqual(['x', 'y'])
  })

  it.each([
    ['could not be reached for a long time', 503],
    ['refused it as it was', 400],
  ])('takes back what was found with it though the memory %s', async (_, status) => {
    const credentialId = await connect(ada, 'linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await choose(ada, credentialId, true)
    const account = await bound(credentialId)
    await list(account)
    await refresh()
    expect(Object.keys(memory.readableBy(account.token))).toHaveLength(1)
    memory.status = status
    await choose(ada, credentialId, false)
    /** More tries than any other delivery is allowed. */
    for (let attempt = 0; attempt < 12; attempt++) await deliverEvents()
    memory.status = 200
    await deliverEvents()
    expect(memory.readableBy(account.token)).toEqual({})
    expect(memory.placesOf(account.token)).toEqual([])
  })

  it('is taken in again in full when turned back on, though nothing it opens has changed', async () => {
    const credentialId = await connect(ada, 'linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await choose(ada, credentialId, true)
    await list(await bound(credentialId))
    await refresh()
    await choose(ada, credentialId, false)
    await deliverEvents()
    await sweepAccounts(Date.now() + 60_000)
    await refresh()
    expect(memory.documents.size).toBe(0)

    await choose(ada, credentialId, true)
    const again = await bound(credentialId)
    await list(again)
    await refresh()
    await refresh()
    expect(Object.values(memory.readableBy(again.token))).toEqual([
      expect.stringContaining('Hello'),
    ])
  })

  it('has a Slack account seen in its channels and taken back from them, with nothing else kept', async () => {
    const credentialId = await connect(ada, 'slack')
    slack.add({
      id: 'C1',
      name: 'general',
      messages: [{ ts: slackTime(3 * DAY_MS), user: 'U1', text: 'Hello' }],
    })
    await choose(ada, credentialId, true)
    const account = await bound(credentialId)
    await list(account)
    await refresh()
    expect(memory.placesOf(account.token)).toEqual(['#general'])
    expect(memory.documents.size).toBe(0)
    await choose(ada, credentialId, false)
    await deliverEvents()
    expect(memory.placesOf(account.token)).toEqual([])
    expect(memory.requests.flatMap(({ items }) => items.map(({ action }) => action))).not.toContain(
      'save'
    )
  })

  it('cannot be turned back on while what was found with it before is still being taken back', async () => {
    const credentialId = await connect(ada, 'slack')
    await choose(ada, credentialId, true)
    await choose(ada, credentialId, false)
    await expect(choose(ada, credentialId, true)).rejects.toMatchObject({
      code: 'conflict',
    })
    await deliverEvents()
    await expect(choose(ada, credentialId, true)).resolves.toMatchObject({
      account: { isCrawled: true },
    })
  })
})

describe('a withdrawal', () => {
  it('ends once its organization is gone, though the memory refuses it', async () => {
    const mine = await bind(ada, 'slack')
    slack.add({ id: 'C1', name: 'general' })
    await list(mine)
    memory.refuse = ({ action }) => action === 'forget'
    await choose(ada, mine.credentialId, false)
    await db.delete(organization).where(eq(organization.id, organizationId))
    await deliverEvents()
    const [event] = await db
      .select()
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload} ->> 'kind' = 'forget'`)
    expect(event).toMatchObject({ status: 'completed' })
  })

  it('waits, spending none of its attempts, while the memory refuses it', async () => {
    const mine = await bind(ada, 'slack')
    slack.add({ id: 'C1', name: 'general' })
    await list(mine)
    expect(memory.placesOf(mine.token)).toEqual(['#general'])
    memory.refuse = ({ action }) => action === 'forget'
    await choose(ada, mine.credentialId, false)
    await deliverEvents()
    const [event] = await db
      .select()
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload} ->> 'kind' = 'forget'`)
    expect(event).toMatchObject({ status: 'pending', attempts: 0 })
    memory.refuse = undefined
    await deliverEvents()
    expect(memory.placesOf(mine.token)).toEqual([])
  })

  it('waits, spending none of its attempts, when it cannot be read', async () => {
    /** As one enqueued before a change to what a withdrawal carries. */
    await enqueueOutboxEvent(db, SOURCE_DELIVERY_EVENT, {
      kind: 'forget',
      organizationId,
      accountToken: 'slack:T1:U1',
    })
    await deliverEvents()
    const [event] = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.eventType, SOURCE_DELIVERY_EVENT))
    expect(event).toMatchObject({ status: 'pending', attempts: 0 })
  })
})

describe('what a reader may open', () => {
  const tokensOf = (person: Person) => resolveReaderTokens(person.userId, organizationId)

  it("includes an account crawled through another member's connection, while their own works", async () => {
    await connect(ada, 'linear', null, 'one-account')
    const theirs = await connect(grace, 'linear', null, 'one-account')
    await bindNew()
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    expect(await tokensOf(ada)).toContain(row.accountToken)
    expect(await tokensOf(grace)).toContain(row.accountToken)
    await db
      .update(credential)
      .set({ managedOauthStatus: 'needs_reauth' })
      .where(eq(credential.id, theirs))
    expect(await tokensOf(grace)).toBeUndefined()
    expect(await tokensOf(ada)).toContain(row.accountToken)
  })

  it('is nothing, and the account waits to be reconnected, once its connection loses a scope it needs', async () => {
    const mine = await bind(ada, 'slack')
    slack.add({ id: 'C1', name: 'general' })
    await list(mine)
    await db
      .update(credential)
      .set({ grantedScopes: ['channels:read'] })
      .where(eq(credential.id, mine.credentialId))
    expect(await tokensOf(ada)).toBeUndefined()
    await list(mine)
    const [row] = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    expect(row.status).toBe('paused')
  })

  it('is taken back from the crawler too once no reader counts its connection', async () => {
    const mine = await bind(ada, 'linear')
    await bind(grace, 'linear')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    linear.addIssue({ team: 'eng', title: 'Hello' })
    await list(mine)
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toHaveLength(1)
    /** Its connection ends up under another member's enrollment, so it is not Ada's to read through. */
    const [theirs] = await db
      .select({ id: credentialGroupEnrollment.id })
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.userId, grace.userId))
    await db
      .update(credential)
      .set({ credentialGroupEnrollmentId: theirs.id })
      .where(eq(credential.id, mine.credentialId))
    expect(await tokensOf(ada)).toBeUndefined()
    await sweepAccounts(Date.now() + 60_000)
    await deliverEvents()
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})
  })

  it('is nothing once their address is no longer verified', async () => {
    await bind(ada, 'linear')
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, ada.userId))
    expect(await tokensOf(ada)).toBeUndefined()
  })

  it('is what their crawling-bound accounts see, while those are connected', async () => {
    const mine = await bind(ada, 'slack')
    const theirs = await bind(grace, 'slack')
    expect(await tokensOf(ada)).toEqual([mine.token])
    /** One waiting to be connected again may have lost what it saw. */
    const setStatus = (managedOauthStatus: 'active' | 'needs_reauth') =>
      db.update(credential).set({ managedOauthStatus }).where(eq(credential.id, mine.credentialId))
    await setStatus('needs_reauth')
    expect(await tokensOf(ada)).toBeUndefined()
    await setStatus('active')
    expect(await tokensOf(ada)).toContain(mine.token)
    await db
      .update(credential)
      .set({ managedOauthStatus: 'revoked', revokedAt: new Date() })
      .where(eq(credential.id, mine.credentialId))
    expect(await tokensOf(ada)).toBeUndefined()
    expect(await tokensOf(grace)).toContain(theirs.token)
  })

  it.each([
    ['leaves out one too long for the memory', ['s:one', `s:${'a'.repeat(500)}`], ['s:one']],
    ['is nothing when too many', Array.from({ length: 2001 }, (_, n) => `s:${n}`), undefined],
  ])('%s', async (_name, held, expected) => {
    const accounts = await import('@/lib/mothership/sources/accounts')
    const mocked = vi.spyOn(accounts, 'readerAccountTokens').mockResolvedValue(held)
    try {
      expect(await tokensOf(ada)).toEqual(expected)
    } finally {
      mocked.mockRestore()
    }
  })

  it('is nothing once they are out of the organization', async () => {
    await bind(ada, 'slack')
    await db.delete(member).where(eq(member.userId, ada.userId))
    expect(await tokensOf(ada)).toBeUndefined()
  })
})

describe('refreshing one document', () => {
  const ask = async (person: Person, ref: string) => {
    const chatId = generateId()
    await db.insert(copilotChats).values({
      id: chatId,
      userId: person.userId,
      organizationId,
      type: 'mothership',
      config: { conversationMode: 'assistant' },
      conversationId: generateId(),
    })
    const result = await executeRefreshSource(
      { ref },
      {
        ...person,
        chatId,
        workflowId: '',
        toolCallId: generateId(),
        copilotToolExecution: true,
        requestMode: 'agent',
      }
    )
    return result.output ?? result
  }

  it('has the copy kept of a document gone for whoever asks looked at again, so that it goes', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])
    linear.issues = linear.issues.filter(({ id }) => id !== issue.id)
    expect(await ask(ada, `linear:issue:${issue.id}`)).toMatchObject({ status: 'not_available' })
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})
  })

  it('reads it with the account of whoever asks, by name or by address', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [mine.credentialId],
    })
    const issue = linear.addIssue({
      team: 'deals',
      title: 'Price?',
      description: 'Ten',
    })
    await list(mine)
    await refresh()
    expect(await ask(ada, `linear:issue:${issue.id}`)).toEqual({
      status: 'unchanged',
    })
    linear.change(issue, { description: 'Twelve' })
    expect(await ask(ada, `https://linear.app/acme/issue/${issue.identifier}/price`)).toEqual({
      status: 'refreshed',
    })
    expect(memory.readableBy(mine.token)[issue.id]).toContain('Twelve')
    expect(providers.calls.every(({ token }) => token === mine.credentialId)).toBe(true)
  })

  it('answers alike, and leaves nothing behind, for what is hidden, missing or out of bounds', async () => {
    const mine = await bind(ada, 'linear')
    const theirs = await bind(grace, 'linear')
    const mySlack = await bind(ada, 'slack')
    const myDrive = await bind(ada, 'google-drive')
    linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [mine.credentialId],
    })
    const hidden = linear.addIssue({ team: 'deals', title: 'Secret plan' })
    const ts = slackTime(3 * DAY_MS)
    slack.add({
      id: 'C1',
      name: 'general',
      messages: [{ ts, user: 'U1', text: 'Secret plan' }],
    })
    drive.add({
      id: 'notes',
      readers: [myDrive.credentialId],
      text: 'Secret plan',
    })
    await list(mine, theirs, mySlack, myDrive)
    await refresh()
    memory.requests = []
    const calls = providers.calls.length
    const before = [await items(organizationId), await observations()]
    for (const ref of [
      `linear:issue:${hidden.id}`,
      'linear:issue:a0000000-0000-4000-8000-000000000404',
      'github:issue:acme/app#1',
      'https://example.test/page',
      'nonsense',
    ])
      expect(await ask(grace, ref)).toEqual({ status: 'not_available' })
    /** What a source keeps only the places of is read when asked, never refreshed into memory. */
    for (const ref of [
      `slack:thread:C1:${ts}`,
      `https://acme.slack.com/archives/C1/p${ts.replace('.', '')}`,
      'google-drive:file:notes',
      'https://docs.google.com/document/d/notes/edit',
    ])
      expect(await ask(ada, ref)).toEqual({ status: 'not_available' })
    expect(memory.requests).toEqual([])
    expect(
      providers.calls.slice(calls).filter(({ token }) => token !== theirs.credentialId)
    ).toEqual([])
    expect([await items(organizationId), await observations()]).toEqual(before)
  })

  it("reads with the account of whoever asks, though the crawler reaches it through another member's connection", async () => {
    const mine = await connect(ada, 'linear', null, 'one-account')
    const theirs = await connect(grace, 'linear', null, 'one-account')
    await choose(ada, mine, true)
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine, theirs] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(await bound(mine))
    await refresh()
    linear.change(issue, { description: 'Nine' })
    const reads = linear.readsBy.length
    expect(await ask(grace, `linear:issue:${issue.id}`)).toMatchObject({ status: 'refreshed' })
    expect(linear.readsBy.slice(reads)).toEqual([theirs])
  })

  it('has the copy of a Linear issue its link names by key looked at again once it is gone', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])
    linear.issues = linear.issues.filter(({ id }) => id !== issue.id)
    expect(await ask(ada, `https://linear.app/acme/issue/${issue.identifier}/price`)).toEqual({
      status: 'not_available',
    })
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})
  })

  it('takes nothing from a document read for someone whose account is opted out as it is read', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    linear.refuse = async () => {
      linear.refuse = undefined
      await choose(ada, mine.credentialId, false)
      expect(await clearObservations(mine.accountId, Date.now() + 60_000)).toBe(true)
      return undefined
    }
    expect(await ask(ada, `https://linear.app/acme/issue/${issue.identifier}/price`)).toEqual({
      status: 'not_available',
    })
    expect(await observations()).toEqual([])
  })

  it('keeps nothing on record of a first save the memory refused outright', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    memory.reject = ({ action }) => (action === 'save' ? 400 : undefined)
    await refresh()
    memory.reject = undefined
    const [row] = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.externalId, issue.id))
    expect(row.deliveredParts).toBe(0)
  })

  it('reads again a document a listing finds while a worker reading it is told it is gone', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])
    const [row] = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.externalId, issue.id))
    await makeItemReadAgain(row.id)
    /** The team's listing finds it unchanged as the worker's read of it is told, once, it is gone. */
    linear.refuse = async ({ body }) => {
      if (!/issue\s*\(\s*id/.test(String(body.query))) return undefined
      linear.refuse = undefined
      await recordNodes(db, { organizationId, provider: SOURCE_PROVIDERS.linear }, [
        {
          tenant: row.tenant,
          type: row.type,
          externalId: row.externalId,
          parent: { type: 'team', externalId: 'deals' },
          name: row.name,
          ...(row.meta && { meta: row.meta }),
          version: row.version,
          document: true,
        },
      ])
      return Response.json({ errors: [{ message: 'Entity not found: Issue' }] })
    }
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])
  })

  it('takes away a document once it is gone though the answer to its first save was lost', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    memory.lose = ({ action }) => action === 'save'
    await refresh()
    memory.lose = undefined
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])
    linear.issues = []
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})
  })

  it("keeps a Linear issue's key when a tool's result about it leaves its address out", async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    const { id, identifier, title, updatedAt } = issue
    await recordSourceRead({
      toolId: 'linear_get_issue',
      credentialId: mine.credentialId,
      params: { issueId: id },
      output: { issue: { id, identifier, title, teamId: 'deals', updatedAt } },
    })
    linear.issues = linear.issues.filter((each) => each.id !== id)
    await ask(ada, `https://linear.app/acme/issue/${identifier}/price`)
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})
  })

  it('leaves the copy of a Linear issue alone when a link names its key in another workspace', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    linear.issues = linear.issues.filter(({ id }) => id !== issue.id)
    expect(await ask(ada, `https://linear.app/other/issue/${issue.identifier}/price`)).toEqual({
      status: 'not_available',
    })
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])
  })

  it('refreshes a Linear issue only in the workspace its link names', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    linear.change(issue, { description: 'Nine' })
    /** The same key in another workspace is another issue. */
    expect(await ask(ada, `https://linear.app/other/issue/${issue.identifier}/price`)).toEqual({
      status: 'not_available',
    })
    expect(memory.readableBy(mine.token)[issue.id]).not.toContain('Nine')
  })

  it('has the copy of a pull request its link names looked at again once it is gone', async () => {
    const mine = await bind(ada, 'github')
    let isGone = false
    const pull = {
      number: 2,
      title: 'Fix crash',
      state: 'open',
      body: 'About the fix',
      html_url: 'https://github.com/Acme/app/pull/2',
      updated_at: new Date(Date.now() - DAY_MS).toISOString(),
      created_at: new Date(Date.now() - 2 * DAY_MS).toISOString(),
    }
    providers.on('api.github.com', ({ url: { pathname } }) => {
      if (pathname === '/user/repos')
        return [{ full_name: 'Acme/app', updated_at: pull.updated_at }]
      if (pathname === '/repos/Acme/app/issues') return isGone ? [] : [pull]
      if (pathname.endsWith('/issues/2'))
        return isGone ? Response.json({ message: 'Not Found' }, { status: 404 }) : pull
      return []
    })
    await list(mine)
    await refresh()
    expect(memory.saved('Acme/app#2')).toMatchObject({ type: 'pull-request' })
    isGone = true
    expect(await ask(ada, 'https://github.com/Acme/app/pull/2')).toEqual({
      status: 'not_available',
    })
    await refresh()
    expect(memory.saved('Acme/app#2')).toBeUndefined()
  })

  it("has nobody's copy read again for someone who sees only its place, where pages have readers of their own", async () => {
    const theirs = await bind(grace, 'confluence')
    const mine = await bind(ada, 'confluence')
    confluence.add({ id: 'plan', readers: [theirs.credentialId] })
    await list(theirs, mine)
    await refresh()
    expect(Object.keys(memory.readableBy(theirs.token))).toEqual(['plan'])
    expect(memory.placesOf(mine.token)).toEqual(['HR'])
    const before = confluence.readsBy.length
    expect(await ask(ada, 'confluence:page:plan')).toEqual({ status: 'not_available' })
    await refresh()
    expect(confluence.readsBy.slice(before)).not.toContain(theirs.credentialId)
  })

  it('has a copy that may no longer be kept taken away soon', async () => {
    const mine = await bind(ada, 'confluence')
    const page = confluence.add({ id: 'plan', readers: [mine.credentialId] })
    await list(mine)
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toEqual(['plan'])
    page.status = 'archived'
    expect(await ask(ada, 'confluence:page:plan')).toEqual({
      status: 'not_available',
    })
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})
  })
})

describe('an organization that blocks personal connections', () => {
  afterEach(() => {
    personal.blocks = undefined
  })

  it('has nothing read again with its accounts', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    const [row] = await db
      .select()
      .from(assistantSourceItem)
      .where(eq(assistantSourceItem.externalId, issue.id))
    await makeItemReadAgain(row.id)
    const reads = linear.readsBy.length
    personal.blocks = organizationId
    await refresh()
    expect(linear.readsBy).toHaveLength(reads)
  })

  it('has no places sent for its accounts', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    await list(mine)
    const sent = memory.requests.length
    personal.blocks = organizationId
    await db.transaction((tx) =>
      enqueueSourceDelivery(tx, { kind: 'places', accountId: mine.accountId, runId: 'again' })
    )
    await deliverEvents()
    expect(memory.requests).toHaveLength(sent)
  })

  it('has its accounts withdrawn by the sweep, and what they found taken back', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    expect(Object.keys(memory.readableBy(mine.token))).toHaveLength(1)
    personal.blocks = organizationId
    await sweepAccounts(Date.now() + 60_000)
    await deliverEvents()
    expect(memory.readableBy(mine.token)).toEqual({})
    const accounts = await db
      .select()
      .from(assistantSourceAccount)
      .where(eq(assistantSourceAccount.organizationId, organizationId))
    expect(accounts.filter(({ status }) => status === 'active')).toEqual([])
  })
})

describe('what the assistant reads for someone', () => {
  const read = async (credentialId: string, toolId: string, params: Record<string, unknown>) => {
    const result = await executeTool(
      toolId,
      { ...params, accessToken: credentialId },
      {
        operationContext: {
          workflowId: '',
          organizationId,
          userId: ada.userId,
          organizationSourceRead: true,
        },
      }
    )
    expect(result).toMatchObject({ success: true })
    await recordSourceRead({
      toolId,
      credentialId,
      params,
      output: result.output,
    })
    return result
  }

  it('takes nothing from a read when its account is opted out and cleared as it is taken in', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    const flags = await import('@/lib/core/config/feature-flags')
    const isEnabled = flags.isFeatureEnabled
    let isOptingOut = true
    /**
     * The opt-out lands after the read found the account, before it records what it saw. One that
     * comes after the read took its lock waits for it, and clears what it recorded.
     */
    const meanwhile = vi.spyOn(flags, 'isFeatureEnabled').mockImplementation(async (...args) => {
      if (isOptingOut && args[0] === 'assistant-document-memory') {
        isOptingOut = false
        await choose(ada, mine.credentialId, false)
        expect(await clearObservations(mine.accountId, Date.now() + 60_000)).toBe(true)
      }
      return isEnabled(...args)
    })
    const { id, identifier, title, updatedAt } = issue
    try {
      await recordSourceRead({
        toolId: 'linear_get_issue',
        credentialId: mine.credentialId,
        params: { issueId: id },
        output: { issue: { id, identifier, title, teamId: 'deals', updatedAt } },
      })
    } finally {
      meanwhile.mockRestore()
    }
    expect(isOptingOut).toBe(false)
    expect(await observations()).toEqual([])
  })

  it('shows that they can see it, and has it read again once, if it changed', async () => {
    const mine = await bind(ada, 'linear')
    const theirs = await bind(grace, 'linear')
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: [theirs.credentialId],
    })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine, theirs)
    await refresh()
    expect(memory.readableBy(mine.token)).toEqual({})

    /** Reading it shows nothing of its team: only the next listing does. */
    deals.members = [mine.credentialId, theirs.credentialId]
    const asked = { issueId: issue.id }
    await read(mine.credentialId, 'linear_get_issue', asked)
    await deliverEvents()
    await refresh()
    expect(memory.placesOf(mine.token)).toEqual([])
    expect(memory.readableBy(mine.token)).toEqual({})
    await list(mine)
    await refresh()
    expect(memory.placesOf(mine.token)).toEqual(['Deals'])
    expect(Object.keys(memory.readableBy(mine.token))).toEqual([issue.id])

    const before = linear.readsBy.length
    await read(mine.credentialId, 'linear_get_issue', asked)
    expect(await refresh()).toBe(0)
    expect(linear.readsBy).toHaveLength(before + 1)

    linear.change(issue, { description: 'Nine' })
    await read(mine.credentialId, 'linear_get_issue', asked)
    await refresh()
    expect(memory.readableBy(mine.token)[issue.id]).toContain('Nine')
  })

  it('opens nothing of a private team to someone it shares one issue with', async () => {
    const mine = await bind(ada, 'linear')
    const theirs = await bind(grace, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [theirs.credentialId] })
    const shared = linear.addIssue({
      team: 'deals',
      title: 'Price?',
      sharedWith: [mine.credentialId],
    })
    linear.addIssue({ team: 'deals', title: 'Margins' })
    await list(mine, theirs)
    await refresh()
    await read(mine.credentialId, 'linear_get_issue', { issueId: shared.id })
    await deliverEvents()
    await refresh()
    await list(mine)
    await refresh()
    expect(memory.placesOf(mine.token)).toEqual([])
    expect(memory.readableBy(mine.token)).toEqual({})
  })

  it('says nothing of accounts the crawler is not bound to, or of other tools', async () => {
    const mine = await bind(ada, 'linear')
    const notBound = await connect(grace, 'linear')
    const myDrive = await bind(ada, 'google-drive')
    linear.addTeam({ id: 'eng', name: 'Engineering' })
    const issue = linear.addIssue({ team: 'eng', title: 'Hello' })
    drive.add({ id: 'notes', readers: [myDrive.credentialId] })
    await list(mine, myDrive)
    await refresh()
    memory.requests = []
    const before = [await items(organizationId), await observations()]
    await read(notBound, 'linear_get_issue', { issueId: issue.id })
    await read(mine.credentialId, 'linear_list_teams', {})
    await refresh()
    expect([await items(organizationId), await observations()]).toEqual(before)
    expect(memory.requests).toEqual([])
  })

  it('takes nothing from a read through a connection reconnected as another account', async () => {
    const mine = await bind(ada, 'linear')
    linear.addTeam({ id: 'deals', name: 'Deals', members: [mine.credentialId] })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine)
    await refresh()
    linear.change(issue, { description: 'Nine' })
    await db
      .update(credential)
      .set({ providerSubjectId: 'someone-else' })
      .where(eq(credential.id, mine.credentialId))
    const before = [await items(organizationId), await observations()]
    await read(mine.credentialId, 'linear_get_issue', { issueId: issue.id })
    expect([await items(organizationId), await observations()]).toEqual(before)
  })

  it('counts what a read shows for the listing on at the time', async () => {
    const mine = await bind(ada, 'confluence')
    confluence.add({ id: 'plans', readers: [mine.credentialId] })
    await list(mine)
    clearAtlassianCloudIdCache()
    /** A listing starts after the read's account was looked up, and before what it saw is written. */
    let lookups = 0
    confluence.refuse = async ({ url }) => {
      if (!url.pathname.endsWith('accessible-resources') || ++lookups < 2) return undefined
      confluence.refuse = undefined
      await db
        .update(assistantSourceAccount)
        .set({
          syncState: {
            runId: 'listing-on',
            startedAt: new Date().toISOString(),
            partial: false,
            tasks: [],
          },
        })
        .where(eq(assistantSourceAccount.organizationId, organizationId))
      return undefined
    }
    await read(mine.credentialId, 'confluence_retrieve', {
      domain: 'acme.atlassian.net',
      pageId: 'plans',
    })
    expect(lookups).toBe(2)
    expect((await observations()).map(({ runId }) => runId)).toContain('listing-on')
  })

  it('takes what the newer GitHub read tools show as it does the older', async () => {
    const mine = await bind(ada, 'github')
    const author = { login: 'ada', id: 1, avatar_url: '', html_url: '', type: 'User' }
    const branch = (ref: string) => ({ label: ref, ref, sha: ref })
    const shown = (kind: string, number: number) => ({
      id: number,
      number,
      title: 'Crash',
      state: 'open',
      body: 'Seen twice',
      html_url: `https://github.com/Acme/app/${kind}/${number}`,
      diff_url: `https://github.com/Acme/app/${kind}/${number}.diff`,
      updated_at: '2026-01-02T03:04:05Z',
      created_at: '2026-01-01T03:04:05Z',
      closed_at: null,
      merged_at: null,
      user: author,
      head: branch('fix'),
      base: branch('main'),
      merged: false,
      mergeable: null,
      merged_by: null,
      comments: 0,
      review_comments: 0,
      commits: 1,
      additions: 0,
      deletions: 0,
      changed_files: 0,
    })
    providers.on('api.github.com', ({ url: { pathname } }) =>
      pathname.endsWith('/issues/1')
        ? shown('issues', 1)
        : pathname.endsWith('/pulls/2')
          ? shown('pull', 2)
          : []
    )
    const readOf = async (toolId: string, params: Record<string, unknown>) => {
      const { output } = await read(mine.credentialId, toolId, {
        owner: 'Acme',
        repo: 'app',
        apiKey: mine.credentialId,
        ...params,
      })
      return SOURCE_PROVIDERS.github.reads?.[toolId]?.(params, output)
    }
    const issue = await readOf('github_get_issue', { issue_number: 1 })
    const pull = await readOf('github_pr', { pullNumber: 2 })
    expect(issue).toMatchObject({ externalId: 'Acme/app#1', version: '2026-01-02T03:04:05Z' })
    expect(pull).toMatchObject({ externalId: 'Acme/app#2' })
    expect(await readOf('github_get_issue_v2', { issue_number: 1 })).toEqual(issue)
    expect(await readOf('github_pr_v2', { pullNumber: 2 })).toEqual(pull)
  })

  it('takes a read only from a site the account itself reaches, whatever site the read named', async () => {
    const mine = await bind(ada, 'confluence')
    const theirs = await bind(grace, 'confluence')
    /** Grace's account reaches another site, where the space and the page have the same ids. */
    confluence.sitesOf[theirs.credentialId] = [
      {
        id: '22222222-2222-4222-8222-222222222222',
        url: 'https://beta.atlassian.net',
      },
    ]
    confluence.add({
      id: 'plans',
      readers: [mine.credentialId, theirs.credentialId],
    })
    await list(mine, theirs)
    await refresh()
    const before = await observations()
    /** Atlassian answers from the one site Ada's account reaches, not the one the read named. */
    await read(mine.credentialId, 'confluence_retrieve', {
      domain: 'beta.atlassian.net',
      pageId: 'plans',
    })
    await refresh()
    expect(await observations()).toEqual(before)
  })

  it('takes no read that names its site by id, since that site answers whatever host is named', async () => {
    const mine = await bind(ada, 'confluence')
    const theirs = await bind(grace, 'confluence')
    confluence.add({ id: 'plans', readers: [mine.credentialId, theirs.credentialId] })
    await list(theirs)
    await refresh()
    const before = await observations()
    await read(mine.credentialId, 'confluence_retrieve', {
      domain: 'acme.atlassian.net',
      cloudId: '22222222-2222-4222-8222-222222222222',
      pageId: 'plans',
    })
    await refresh()
    expect(await observations()).toEqual(before)
  })

  it('is noted after any tool call made with a crawling-bound connection, which waits for none of it', async () => {
    const mine = await bind(ada, 'linear')
    const deals = linear.addTeam({
      id: 'deals',
      name: 'Deals',
      members: ['nobody'],
    })
    const issue = linear.addIssue({ team: 'deals', title: 'Price?' })
    await list(mine, await bind(grace, 'linear'))
    deals.members = undefined
    await list(await bind(await addPerson(organizationId), 'linear'))
    expect(memory.placesOf(mine.token)).toEqual([])
    const result = await executeTool(
      'linear_get_issue',
      { issueId: issue.id, credential: mine.credentialId },
      {
        operationContext: {
          workflowId: '',
          organizationId,
          userId: ada.userId,
          organizationSourceRead: true,
        },
      }
    )
    expect(result).toMatchObject({ success: true })
    /** The read is recorded, under the team a listing found, and shows nothing of the team. */
    await vi.waitFor(async () => {
      const [row] = await db
        .select()
        .from(assistantSourceItem)
        .where(eq(assistantSourceItem.externalId, issue.id))
      expect(row).toMatchObject({ parentExternalId: 'deals' })
    })
    await deliverEvents()
    expect(memory.placesOf(mine.token)).toEqual([])
  })
})

it('calls only tools that exist and change nothing, and notes the reads its providers explain', () => {
  const known = tools as Record<string, { effect?: string }>
  const providersByKey = Object.values(SOURCE_PROVIDERS)
  /** A source keeps only places where the memory says it does, and nowhere else. */
  const topology = providersByKey
    .filter(({ storage }) => storage === 'topology')
    .map(({ key }) => key)
  expect(topology.sort()).toEqual([...TOPOLOGY_ONLY_PROVIDERS].sort())
  for (const { key, tools: called } of providersByKey)
    for (const id of called) expect([key, id, known[id]?.effect]).toEqual([key, id, 'read'])
  const explained = providersByKey.flatMap(({ key, reads }) =>
    Object.keys(reads ?? {}).map((id) => [id, key])
  )
  expect(Object.fromEntries(explained)).toEqual(SOURCE_READ_TOOLS)
  for (const [id] of explained) expect(known[id]?.effect).toBe('read')
})
