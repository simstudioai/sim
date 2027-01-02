import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceItem,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { vi } from 'vitest'
import { OUTBOX_HANDLER_GROUPS } from '@/lib/core/outbox/handlers'
import { processOutboxEvents } from '@/lib/core/outbox/service'
import * as transport from '@/lib/core/security/input-validation.server'
import {
  SourceBatchInput,
  type SourceItem,
  TOPOLOGY_ONLY_PROVIDERS,
} from '@/lib/mothership/generated/memory-sources'
import { syncAccountAccess } from '@/lib/mothership/sources/access-sync'
import { credentialToken } from '@/lib/mothership/sources/accounts'
import type { SourceOutcome } from '@/lib/mothership/sources/delivery'
import { SOURCE_DELIVERY_EVENT } from '@/lib/mothership/sources/delivery-event'
import { refreshDueItems } from '@/lib/mothership/sources/item-refresh'
import { SOURCE_PROVIDERS } from '@/lib/mothership/sources/providers'
import type { SourceProviderKey } from '@/lib/mothership/sources/types'
/** Loaded here, since the registry takes longer to load than a test may. */
import '@/tools'

type Save = Extract<SourceItem, { action: 'save' }>
interface Held {
  parts: Map<string, Save>
  access: string[]
}

interface HeldPlace {
  name: string
  meta?: Record<string, string>
  /** The accounts seen to see it, with the run and the time they were last seen in. */
  accounts: Map<string, { runId: string; observedAt: string }>
}

/**
 * The assistant's memory service, over HTTP and by the contract's rules, so a wrong order or a
 * wrong token ends in the wrong person reading something and not only in a wrong call.
 */
export class FakeMemory {
  documents = new Map<string, Held>()
  /** Latest time each document was heard of, kept after it is removed. */
  latest = new Map<string, string>()
  places = new Map<string, HeldPlace>()
  /** The accounts the memory has heard of, by organization and token, and when each was last listed. */
  accounts = new Map<string, string>()
  /** When each account was last forgotten: nothing observed before then names it again. */
  forgotten = new Map<string, string>()
  /** Until when each account was vouched for, by organization and token. A forget takes it back. */
  vouches = new Map<string, string>()
  /** Answers a request holding an item this picks with that status instead. */
  reject?: (item: SourceItem) => number | undefined
  /** Answers the items this picks as refused, taking nothing. */
  refuse?: (item: SourceItem) => boolean
  /** Leaves the items this picks out of its answer, taking nothing of them. */
  omit?: (item: SourceItem) => boolean
  /** Takes a request holding an item this picks, then answers as if it failed: the answer is lost. */
  lose?: (item: SourceItem) => boolean
  requests: SourceBatchInput[] = []
  /** Why requests broke the contract. A suite expects none. */
  invalid: string[] = []
  isOff = false
  status = 200
  private server?: Server

  async start(): Promise<string> {
    this.server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const parsed = SourceBatchInput.safeParse(JSON.parse(Buffer.concat(chunks).toString()))
      if (!parsed.success) {
        this.invalid.push(parsed.error.message)
        return void response.writeHead(400).end('{}')
      }
      const input = parsed.data
      this.requests.push(input)
      const status = input.items.map((item) => this.reject?.(item)).find(Boolean) ?? this.status
      if (status !== 200) return void response.writeHead(status).end('{}')
      const results = input.items
        .filter((item) => !this.omit?.(item))
        .map((item) => ({
          itemId: item.itemId,
          /** Taking things away still applies to what it holds, as the memory does, but a part is kept. */
          outcome:
            this.isOff &&
            !['forget', 'retag'].includes(item.action) &&
            !(item.action === 'remove' && !('partOf' in item && item.partOf))
              ? 'off'
              : this.refuse?.(item)
                ? 'refused'
                : this.take(input.organizationId, item),
        }))
      if (input.items.some((item) => this.lose?.(item)))
        return void response.writeHead(503).end('{}')
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ results }))
    })
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  reset(): void {
    this.documents.clear()
    this.latest.clear()
    this.places.clear()
    this.accounts.clear()
    this.forgotten.clear()
    this.vouches.clear()
    this.reject = undefined
    this.refuse = undefined
    this.omit = undefined
    this.lose = undefined
    this.organizationId = undefined
    this.requests = []
    this.invalid = []
    this.isOff = false
    this.status = 200
  }

  stop(): Promise<unknown> {
    this.server?.closeAllConnections()
    return new Promise((resolve) => this.server?.close(resolve))
  }

  /** As the memory does, each organization's documents, places and accounts are its own. */
  private take(organizationId: string, item: SourceItem): SourceOutcome {
    /** As the memory does; and since Sim must never send one, the suite fails on it too. */
    if (
      ['save', 'remove', 'retag'].includes(item.action) &&
      'provider' in item &&
      TOPOLOGY_ONLY_PROVIDERS.some((key) => key === item.provider)
    ) {
      this.invalid.push(`A ${item.action} for ${item.provider}, which keeps only places`)
      return 'refused'
    }
    const accountKey = (account: string) => `${organizationId}|${account}`
    /** As the memory does: a later time wins, so one delivered late never shortens it. */
    if (item.action === 'fresh') {
      if ((this.vouches.get(accountKey(item.account)) ?? '') < item.until)
        this.vouches.set(accountKey(item.account), item.until)
      return 'applied'
    }
    const key = (id: string) => `${organizationId}|${item.provider}|${item.tenant}|${id}`
    switch (item.action) {
      case 'forget': {
        const forgottenAt = this.forgotten.get(accountKey(item.account)) ?? ''
        if (forgottenAt < item.observedAt)
          this.forgotten.set(accountKey(item.account), item.observedAt)
        /** As the memory does: one not listed since it was forgotten loses its vouch. */
        const lastForgotten = this.forgotten.get(accountKey(item.account)) ?? ''
        if ((this.accounts.get(accountKey(item.account)) ?? '') <= lastForgotten)
          this.vouches.delete(accountKey(item.account))
        /** As the memory does: only what was read until the withdrawal goes, however late it comes. */
        for (const [id, place] of this.places) {
          const seen = place.accounts.get(item.account)
          if (id.startsWith(`${organizationId}|`) && seen && seen.observedAt <= item.observedAt)
            place.accounts.delete(item.account)
        }
        for (const [id, held] of this.documents) {
          if (!id.startsWith(`${organizationId}|`)) continue
          if ((this.latest.get(id) ?? '') > item.observedAt) continue
          held.access = held.access.filter((token) => token !== item.account)
          if (!held.access.length) this.documents.delete(id)
        }
        return 'applied'
      }
      case 'observe': {
        /** As the memory does: a listing read before, or as, the account was withdrawn is refused. */
        const forgottenAt = this.forgotten.get(accountKey(item.account))
        if (forgottenAt !== undefined && item.observedAt <= forgottenAt) return 'stale'
        if ((this.accounts.get(accountKey(item.account)) ?? '') < item.observedAt)
          this.accounts.set(accountKey(item.account), item.observedAt)
        for (const node of item.nodes) {
          const id = key(`${node.type}:${node.externalId}`)
          const place: HeldPlace = this.places.get(id) ?? {
            name: node.name,
            accounts: new Map(),
          }
          place.name = node.name
          place.meta = node.meta
          place.accounts.set(item.account, {
            runId: item.runId,
            observedAt: item.observedAt,
          })
          this.places.set(id, place)
        }
        /** As the memory does: what was seen before the run began, and not in it, goes. */
        if (item.complete)
          for (const [id, place] of this.places) {
            const seen = place.accounts.get(item.account)
            if (
              id.startsWith(key('')) &&
              seen &&
              seen.runId !== item.runId &&
              seen.observedAt < item.runStartedAt
            )
              place.accounts.delete(item.account)
          }
        return 'applied'
      }
    }
    const id = key(('partOf' in item && item.partOf) || item.externalId)
    const observedAt = item.observedAt ?? new Date().toISOString()
    if ((this.latest.get(id) ?? '') > observedAt) return 'stale'
    const held = this.documents.get(id)
    /** As the memory does: an account forgotten since this was observed does not come back by it. */
    const access =
      'access' in item
        ? item.access.filter((token) => {
            /** A withdrawal wins a tie. */
            const forgottenAt = this.forgotten.get(accountKey(token))
            return forgottenAt === undefined || forgottenAt < observedAt
          })
        : []
    if ('access' in item && !access.length) return 'stale'
    if (item.action === 'retag') {
      if (!held) return 'missing'
      this.latest.set(id, observedAt)
      held.access = access
      return 'applied'
    }
    this.latest.set(id, observedAt)
    if (item.action === 'remove') {
      if (item.partOf) held?.parts.delete(item.externalId)
      else this.documents.delete(id)
      return held ? 'applied' : 'unchanged'
    }
    const before = held?.parts.get(item.externalId)
    const parts = held?.parts ?? new Map<string, Save>()
    parts.set(item.externalId, item)
    this.documents.set(id, { parts, access })
    return before?.content === item.content && before.open === item.open ? 'unchanged' : 'applied'
  }

  /** The organization the suite's assertions are about; the helpers below read only its state. */
  organizationId?: string

  private isOurs(id: string): boolean {
    return !this.organizationId || id.startsWith(`${this.organizationId}|`)
  }

  /** The documents a reader with these tokens finds, by name, with all their text. */
  readableBy(...tokens: string[]): Record<string, string> {
    return Object.fromEntries(
      [...this.documents.entries()]
        .filter(
          ([id, held]) => this.isOurs(id) && held.access.some((token) => tokens.includes(token))
        )
        .map(([id, held]) => [
          id.split('|').slice(3).join('|'),
          [...held.parts.values()].map((part) => part.content).join(''),
        ])
        .sort()
    )
  }

  /**
   * Until when what the account reaches is shown, as the memory decides: never while it has not
   * been vouched for, nor while it is forgotten and not listed since.
   */
  freshUntil(token: string): string | null {
    const key = `${this.organizationId}|${token}`
    const forgottenAt = this.forgotten.get(key)
    if (forgottenAt !== undefined && (this.accounts.get(key) ?? '') <= forgottenAt) return null
    return this.vouches.get(key) ?? null
  }

  placesOf(token: string): string[] {
    return [...this.places.entries()]
      .filter(([id, { accounts }]) => this.isOurs(id) && accounts.has(token))
      .map(([, { name }]) => name)
      .sort()
  }

  saved(externalId: string): Save | undefined {
    for (const [id, held] of this.documents) {
      const part = this.isOurs(id) ? held.parts.get(externalId) : undefined
      if (part) return part
    }
    return undefined
  }
}

export interface FakeRequest {
  url: URL
  /** Whose connection the call was made with. */
  token: string
  body: Record<string, unknown>
}

/** Provider APIs by host. Anything not set up here is refused, so no test reaches a real one. */
export class FakeProviders {
  calls: FakeRequest[] = []
  private hosts = new Map<string, (request: FakeRequest) => unknown>()

  on(host: string, answer: (request: FakeRequest) => unknown): void {
    this.hosts.set(host, answer)
  }

  count(matching: string, token?: string): number {
    return this.calls.filter(
      (call) => call.url.href.includes(matching) && (!token || call.token === token)
    ).length
  }

  async respond(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const answer = this.hosts.get(url.hostname)
    if (!answer) throw new Error(`No fake provider answers ${url.hostname}`)
    const text = await request.text()
    const call: FakeRequest = {
      url,
      token: (request.headers.get('authorization') ?? '').replace(/^Bearer /, ''),
      body: text.startsWith('{') ? JSON.parse(text) : {},
    }
    this.calls.push(call)
    const answered = await answer(call)
    return answered instanceof Response ? answered : Response.json(answered)
  }
}

/** Sends every call to a provider, by either way out of the app, to the fakes. */
export function interceptNetwork(memoryUrl: string, providers: () => FakeProviders): void {
  vi.spyOn(transport, 'validateUrlWithDNS').mockImplementation(async (url) => ({
    isValid: true,
    resolvedIP: '203.0.113.1',
    originalHostname: new URL(url ?? '').hostname,
  }))
  vi.spyOn(transport, 'secureFetchWithPinnedIP').mockImplementation(async (url, _ip, options) => {
    const response = await providers().respond(url, {
      method: options?.method,
      headers: options?.headers as Record<string, string>,
      ...(typeof options?.body === 'string' && { body: options.body }),
    })
    return {
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      url,
      headers: new transport.SecureFetchHeaders(Object.fromEntries(response.headers)),
      body: response.body,
      text: () => response.text(),
      json: () => response.json(),
      arrayBuffer: () => response.arrayBuffer(),
    }
  })
  const network = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(memoryUrl)
      ? network(input, init)
      : providers().respond(input, init)
  )
}

/** What the fixtures made, so that they take away nothing else. */
const made = { organizations: new Set<string>(), people: new Set<string>() }

/** Leaves no sources or deliveries behind from an earlier test. */
export async function forgetEverything(): Promise<void> {
  const organizations = [...made.organizations]
  if (organizations.length) {
    await db
      .delete(assistantSourceItem)
      .where(inArray(assistantSourceItem.organizationId, organizations))
    await db
      .delete(assistantSourceAccount)
      .where(inArray(assistantSourceAccount.organizationId, organizations))
  }
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, SOURCE_DELIVERY_EVENT))
}

/** Takes away everything the fixtures made, for after a suite. */
export async function removeFixtures(): Promise<void> {
  await forgetEverything()
  const [organizations, people] = [[...made.organizations], [...made.people]]
  if (people.length) await db.delete(user).where(inArray(user.id, people))
  if (organizations.length)
    await db.delete(organization).where(inArray(organization.id, organizations))
  made.organizations.clear()
  made.people.clear()
}

export interface Person {
  userId: string
  organizationId: string
}

/** An organization whose people can connect every provider on its integrations page. */
export async function addOrganization(): Promise<string> {
  const id = generateId()
  await db
    .insert(organization)
    .values({ id, name: 'Sources fixture', slug: id, createdAt: new Date() })
  made.organizations.add(id)
  await db.insert(credentialGroup).values({
    id: generateId(),
    organizationId: id,
    publicId: generateId(),
    name: 'Sources fixture',
    options: Object.values(SOURCE_PROVIDERS).map(({ name, credentialProviderId }) => ({
      id: credentialProviderId,
      provider: credentialProviderId,
      label: name,
      authorizationAppId: 'fixture',
      requiredScopes: [],
      scopeVersion: 1,
      required: false,
      status: 'active',
    })),
  })
  return id
}

export async function addPerson(
  organizationId: string,
  { emailVerified = true }: { emailVerified?: boolean } = {}
): Promise<Person> {
  const userId = generateId()
  made.people.add(userId)
  await db.insert(user).values({
    id: userId,
    email: `${userId}@example.test`,
    name: 'Sources fixture',
    emailVerified,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(member).values({ id: generateId(), userId, organizationId, role: 'member' })
  return { userId, organizationId }
}

/**
 * Connects an account as its owner would on the integrations page. Its token is its own id; a
 * subject connects the same provider account again.
 */
export async function connect(
  { userId, organizationId }: Person,
  key: SourceProviderKey,
  tenant: string | null = key === 'slack' ? 'T1' : null,
  subject?: string
): Promise<string> {
  const provider = SOURCE_PROVIDERS[key]
  const id = generateId()
  const [group] = await db
    .select({ id: credentialGroup.id })
    .from(credentialGroup)
    .where(eq(credentialGroup.organizationId, organizationId))
  const enrollment = {
    credentialGroupId: group.id,
    email: `${userId}@example.test`,
  }
  await db
    .insert(credentialGroupEnrollment)
    .values({
      ...enrollment,
      id: generateId(),
      userId,
      status: 'completed',
      invitationExpiresAt: new Date(Date.now() + 60_000),
      invitedAt: new Date(),
    })
    .onConflictDoNothing()
  const [{ id: enrollmentId }] = await db
    .select({ id: credentialGroupEnrollment.id })
    .from(credentialGroupEnrollment)
    .where(
      and(
        eq(credentialGroupEnrollment.credentialGroupId, group.id),
        eq(credentialGroupEnrollment.userId, userId)
      )
    )
  await db.insert(credential).values({
    id,
    createdBy: userId,
    credentialGroupEnrollmentId: enrollmentId,
    credentialGroupOptionId: provider.credentialProviderId,
    organizationId,
    type: 'managed_oauth',
    displayName: `${provider.name} account`,
    providerId: provider.credentialProviderId,
    managedOauthStatus: 'active',
    managedOauthScopeVersion: 1,
    grantedScopes: [...(provider.requiredScopes ?? [])],
    providerSubjectId: subject ?? `subject-${id}`,
    providerTenantId: tenant,
    authorizationAppId: 'fixture',
    encryptedOauthTokenSet: 'fixture',
    grantedAt: new Date(),
  })
  return id
}

export interface Bound {
  accountId: string
  credentialId: string
  token: string
}

/** Connects an account and binds the crawler to it, without listing it yet. */
export async function bind(
  person: Person,
  key: SourceProviderKey,
  tenant?: string | null
): Promise<Bound> {
  const credentialId = await connect(person, key, tenant)
  const token = await credentialToken(credentialId)
  if (!token) throw new Error('The connection names no account')
  const accountId = generateId()
  await db.insert(assistantSourceAccount).values({
    id: accountId,
    ...person,
    credentialId,
    provider: key,
    accountToken: token,
    epoch: generateId(),
  })
  return { accountId, credentialId, token }
}

/** Lists what each account sees, whenever it is next due, and delivers what came of it. */
export async function list(...accounts: Bound[]): Promise<void> {
  for (const { accountId } of accounts) {
    await db
      .update(assistantSourceAccount)
      .set({ nextSyncAt: new Date(0) })
      .where(eq(assistantSourceAccount.id, accountId))
    await syncAccountAccess(accountId)
  }
  await deliverEvents()
}

/**
 * Delivers every delivery that is waiting, however many, and those they hand on, as the outbox
 * would; one put off for later stays put off.
 */
export async function deliverEvents(): Promise<void> {
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(0) })
    .where(eq(outboxEvent.eventType, SOURCE_DELIVERY_EVENT))
  for (;;) {
    const { processed, retried, deadLettered, leaseLost } = await processOutboxEvents(
      OUTBOX_HANDLER_GROUPS,
      { batchSize: 100 }
    )
    if (processed + retried + deadLettered + leaseLost === 0) return
  }
}

/**
 * Works through everything that is due now or within minutes, as the scheduled workers would.
 * Nothing comes due here by itself, so a place that people just joined is not waited for.
 */
export async function refresh(): Promise<number> {
  const soon = new Date(Date.now() + 15 * 60_000)
  await db
    .update(assistantSourceItem)
    .set({ refreshAt: new Date() })
    .where(
      and(gt(assistantSourceItem.refreshAt, new Date()), lt(assistantSourceItem.refreshAt, soon))
    )
  return refreshDueItems(Date.now() + 60_000)
}

/** Makes every place due to list its documents again, as if its interval had passed. */
export async function passInterval(): Promise<void> {
  await db
    .update(assistantSourceItem)
    .set({
      refreshAt: new Date(0),
      progress: sql`${assistantSourceItem.progress} - 'nextAt'`,
    })
    .where(eq(assistantSourceItem.isDocument, false))
}

export async function items(organizationId: string) {
  const rows = await db
    .select()
    .from(assistantSourceItem)
    .where(eq(assistantSourceItem.organizationId, organizationId))
  return Object.fromEntries(rows.map((row) => [row.externalId, row]))
}
