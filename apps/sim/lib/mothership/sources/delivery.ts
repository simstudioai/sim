import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceItem,
  assistantSourceObservation,
  organization,
  outboxEvent,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { compareStrings, stripTrailingSlashes, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, eq, gt, inArray, min, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  deferOutboxHandler,
  enqueueOutboxEvent,
  INFLIGHT_OUTBOX_STATUSES,
  type OutboxHandlerRegistry,
  OutboxPermanentError,
} from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'
import { subjectTokenTenant } from '@/lib/knowledge/access/tokens'
import { SourceBatchResult, type SourceItem } from '@/lib/mothership/generated/memory-sources'
import { isMemoryEraseOutstanding } from '@/lib/mothership/memories/outstanding-erase'
import { mothershipRequestHeaders } from '@/lib/mothership/request/headers'
import { fetchWorker } from '@/lib/mothership/request/worker/fetch'
import { getMothershipBaseURL } from '@/lib/mothership/server/agent-url'
import { isSourcesEnabled, mayCrawlPersonalAccounts } from '@/lib/mothership/sources/availability'
import { withoutSecrets } from '@/lib/mothership/sources/content'
import { SOURCE_DELIVERY_EVENT } from '@/lib/mothership/sources/delivery-event'

const logger = createLogger('AssistantSourceDelivery')

/** The assistant's service takes at most this many items, and this many bytes once encoded, in one request. */
export const MAX_DELIVERY_ITEMS = 200
const MAX_DELIVERY_BYTES = 2_000_000
/** What a request's items may come to, leaving room for what holds them. */
const ITEMS_BYTES = MAX_DELIVERY_BYTES - 1_000
const DELIVERY_TIMEOUT_MS = 30_000
const NODES_PER_ITEM = 500
/** What one page of places may come to, encoded, so that a request holds a page and more. */
const PAGE_BYTES = MAX_DELIVERY_BYTES / 2
/** How many pages of places are read at once. */
const PAGES_PER_READ = 4
/**
 * How long one run of a places delivery sends before it hands the rest to another, well inside its
 * handler's time, so an account with many places finishes instead of starting over each attempt.
 */
const PLACES_RUN_MS = 45_000
/** How soon a withdrawal the memory could not take is tried again. */
const FORGET_RETRY_MS = 5 * 60_000
const NAME_LENGTH = 1000
/** The details of a place the memory keeps; any other is not sent. */
const PLACE_DETAILS = ['description', 'topic', 'purpose'] as const
const META_LENGTH = 1000
/** Waits for an assistant service that does not serve this yet. */
const UNAVAILABLE_RETRY_MS = 60 * 60_000
/** What a service that predates the route answers. */
const ENDPOINT_MISSING_STATUSES: readonly number[] = [404, 405, 501]

/** How long what an account was last seen to have may be relied on. */
export const EVIDENCE_LIFETIME_MS = 24 * 60 * 60_000

export type SourceOutcome = SourceBatchResult['results'][number]['outcome']

/** The assistant's service did not take a request, which may be sent again. */
export class SourceDeliveryError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'SourceDeliveryError'
  }

  /** The service does not take sources yet, which no other request will change. */
  get isUnavailable(): boolean {
    return ENDPOINT_MISSING_STATUSES.includes(this.status)
  }
}

/** Sends one request, and returns what became of each item. Every item is safe to send again. */
export async function deliverSourceItems(
  organizationId: string,
  items: SourceItem[],
  signal?: AbortSignal
): Promise<Map<string, SourceOutcome>> {
  const baseUrl = stripTrailingSlashes(await getMothershipBaseURL())
  const response = await fetchWorker(`${baseUrl}/api/memories/sources`, {
    method: 'POST',
    headers: mothershipRequestHeaders(),
    body: JSON.stringify({ organizationId, items }),
    signal: AbortSignal.any([
      AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ]),
    redirect: 'error',
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new SourceDeliveryError('The assistant did not take a source update', response.status)
  }
  const { results } = SourceBatchResult.parse(await response.json())
  const outcomes = new Map(results.map(({ itemId, outcome }) => [itemId, outcome]))
  /** An item left unanswered was not taken, so the request is sent again, as after an outage. */
  if (items.some(({ itemId }) => !outcomes.has(itemId)))
    throw new SourceDeliveryError('The assistant left source items unanswered', 502)
  const refused = items.filter(({ itemId }) => outcomes.get(itemId) === 'refused')
  if (refused.length)
    logger.warn('Source items were refused', {
      organizationId,
      items: refused.map((item) => ({
        itemId: item.itemId,
        action: item.action,
        ...('provider' in item && { provider: item.provider }),
      })),
    })
  return outcomes
}

/** When what is delivered was seen, so that the memory can tell it from what came after. */
const observedAt = z.iso.datetime()

const deliverySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('places'),
    observedAt,
    accountId: z.string(),
    runId: z.string(),
    /** One place the account was just seen to have; without it, every place it has. */
    itemId: z.string().optional(),
    /** When the listing began, if this is one; otherwise when the places were seen. */
    runStartedAt: observedAt.optional(),
    /** A listing that left nothing out: what it did not find, the account no longer has. */
    complete: z.boolean().optional(),
    /** A listing that took away all it found gone, which is what the assistant's trust rests on. */
    settled: z.boolean().optional(),
    /** Where an earlier run of this delivery stopped: the tenant, the last place sent, the next page. */
    resume: z
      .object({ tenant: z.string(), after: z.string(), page: z.number().int().nonnegative() })
      .optional(),
  }),
  z.object({
    kind: z.literal('forget'),
    observedAt,
    organizationId: z.string(),
    provider: z.string(),
    accountToken: z.string(),
  }),
])
type SourceDelivery = z.infer<typeof deliverySchema>

export async function enqueueSourceDelivery(
  tx: Pick<DbOrTx, 'insert'>,
  delivery: DistributiveOmit<SourceDelivery, 'observedAt'>
): Promise<void> {
  await enqueueOutboxEvent(tx, SOURCE_DELIVERY_EVENT, {
    ...delivery,
    observedAt: new Date().toISOString(),
  })
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** Whether what was found with an account is still being taken back, which binding it would undo. */
export async function isForgetPending(
  organizationId: string,
  accountToken: string
): Promise<boolean> {
  /** A provider account can be in several organizations, each with its own withdrawals. */
  const [pending] = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, SOURCE_DELIVERY_EVENT),
        inArray(outboxEvent.status, [...INFLIGHT_OUTBOX_STATUSES]),
        sql`${outboxEvent.payload} ->> 'accountToken' = ${accountToken}`,
        sql`${outboxEvent.payload} ->> 'organizationId' = ${organizationId}`
      )
    )
    .limit(1)
  return pending !== undefined
}

/**
 * Sends what the account has when this runs rather than when it was asked for, so a delivery that
 * arrives late or twice still tells the truth.
 */
async function deliverPlaces(
  delivery: Extract<SourceDelivery, { kind: 'places' }>,
  signal: AbortSignal
): Promise<void> {
  const { accountId, runId, itemId, complete, settled, observedAt, runStartedAt, resume } = delivery
  const stopAt = Date.now() + PLACES_RUN_MS
  const [account] = await db
    .select()
    .from(assistantSourceAccount)
    .where(eq(assistantSourceAccount.id, accountId))
  if (!account?.userId || account.status !== 'active') return
  const { organizationId, provider, userId, accountToken } = account
  if (
    !(await isSourcesEnabled(organizationId)) ||
    !(await mayCrawlPersonalAccounts(organizationId))
  )
    return
  const baseUrl = stripTrailingSlashes(await getMothershipBaseURL())
  if (
    await db.transaction((tx) => isMemoryEraseOutstanding(tx, { organizationId, userId }, baseUrl))
  )
    return

  const itsPlaces = and(
    eq(assistantSourceObservation.accountId, accountId),
    eq(assistantSourceItem.isDocument, false),
    itemId ? eq(assistantSourceItem.id, itemId) : undefined
  )
  /**
   * A site the account has lost altogether is told apart only by having been there before. The
   * memory hears of every account at least once, places or not, since that is how it knows whose
   * the account is.
   */
  const known = complete
    ? await db
        .selectDistinct({ tenant: assistantSourceItem.tenant })
        .from(assistantSourceItem)
        .where(
          and(
            eq(assistantSourceItem.organizationId, organizationId),
            eq(assistantSourceItem.provider, provider),
            eq(assistantSourceItem.isDocument, false)
          )
        )
    : await db
        .selectDistinct({ tenant: assistantSourceItem.tenant })
        .from(assistantSourceObservation)
        .innerJoin(
          assistantSourceItem,
          eq(assistantSourceItem.id, assistantSourceObservation.itemId)
        )
        .where(itsPlaces)
  /** In one order every run, so one can start where another stopped. */
  const tenants = (
    known.length ? known.map(({ tenant }) => tenant) : [subjectTokenTenant(accountToken)]
  )
    .sort(compareStrings)
    .filter((tenant) => !resume || compareStrings(tenant, resume.tenant) >= 0)

  let page = resume?.page ?? 0
  const observe = (tenant: string, places: Place[], isComplete: boolean): SourceItem => ({
    itemId: `${runId}:${page++}`,
    action: 'observe',
    provider,
    tenant,
    account: accountToken,
    user: userId,
    runId,
    observedAt,
    runStartedAt: runStartedAt ?? observedAt,
    ...(isComplete && { complete: true }),
    nodes: places.map(nodeOf),
  })
  /** Hands the rest to another run, which starts where this one stopped. */
  const handOn = async (at: NonNullable<typeof resume>) => {
    await enqueueOutboxEvent(db, SOURCE_DELIVERY_EVENT, { ...delivery, resume: at })
  }
  /**
   * Read a few pages at a time, the last page sent alone and last, since it says the others were
   * all there is. The time is looked at after every request, so a run never sends much past it.
   */
  const perRead = NODES_PER_ITEM * PAGES_PER_READ
  for (const [index, tenant] of tenants.entries()) {
    if (index > 0 && Date.now() > stopAt) return handOn({ tenant, after: '', page })
    let after = tenant === resume?.tenant ? resume.after : ''
    for (;;) {
      const read = await db
        .select({
          id: assistantSourceItem.id,
          type: assistantSourceItem.type,
          externalId: assistantSourceItem.externalId,
          parentType: assistantSourceItem.parentType,
          parentExternalId: assistantSourceItem.parentExternalId,
          name: assistantSourceItem.name,
          meta: assistantSourceItem.meta,
          version: assistantSourceItem.version,
        })
        .from(assistantSourceObservation)
        .innerJoin(
          assistantSourceItem,
          eq(assistantSourceItem.id, assistantSourceObservation.itemId)
        )
        .where(
          and(itsPlaces, eq(assistantSourceItem.tenant, tenant), gt(assistantSourceItem.id, after))
        )
        .orderBy(asc(assistantSourceItem.id))
        .limit(perRead + 1)
      const isLast = read.length <= perRead
      const places = read.slice(0, perRead)
      const pages = pagesOf(places)
      const final = isLast ? (pages.pop() ?? []) : undefined
      /** Where to start again after each page: past its last place, at the next page's number. */
      const resumeAfter = new Map<string, NonNullable<typeof resume>>()
      const items = pages.map((nodes) => {
        const item = observe(tenant, nodes, false)
        resumeAfter.set(item.itemId, { tenant, after: nodes[nodes.length - 1].id, page })
        return item
      })
      const requests = [
        ...inRequests(items),
        ...(final ? [[observe(tenant, final, complete === true)]] : []),
      ]
      for (const request of requests) {
        const outcomes = await deliverSourceItems(organizationId, request, signal)
        if ([...outcomes.values()].includes('off')) return
        /** A tenant's last page has no place after it, so the next tenant is where to start. */
        const next = resumeAfter.get(request[request.length - 1].itemId)
        if (next && Date.now() > stopAt) return handOn(next)
      }
      if (isLast) break
      after = places[places.length - 1].id
    }
  }
  if (settled) await renewFreshness(organizationId, signal)
}

const encodedSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')

/** Places in pages of no more than so many, nor so much once encoded. */
function pagesOf<T extends Place>(places: T[]): T[][] {
  const pages: T[][] = []
  let size = 0
  for (const place of places) {
    const length = encodedSize(nodeOf(place))
    const last = pages.at(-1)
    if (!last || last.length === NODES_PER_ITEM || size + length > PAGE_BYTES) {
      pages.push([place])
      size = length
    } else {
      last.push(place)
      size += length
    }
  }
  return pages
}

/** Items grouped into requests that each carry no more than one request may, encoded. */
export function inRequests(items: SourceItem[]): SourceItem[][] {
  const requests: SourceItem[][] = []
  let size = 0
  for (const item of items) {
    /** With the comma that follows it in the request's list. */
    const length = encodedSize(item) + 1
    const last = requests.at(-1)
    if (!last || last.length === MAX_DELIVERY_ITEMS || size + length > ITEMS_BYTES) {
      requests.push([item])
      size = length
    } else {
      last.push(item)
      size += length
    }
  }
  return requests
}

interface Place {
  type: string
  externalId: string
  parentType: string | null
  parentExternalId: string | null
  name: string
  meta: Record<string, string> | null
  version: string
}

/** A channel's topic or a repository's description is as free to hold a key as a page. */
const nodeOf = (place: Place) => ({
  type: place.type,
  externalId: place.externalId,
  ...(place.parentType &&
    place.parentExternalId && {
      parent: { type: place.parentType, externalId: place.parentExternalId },
    }),
  name: truncateAtCodePoint(withoutSecrets(place.name), NAME_LENGTH - 3).trim() || place.externalId,
  ...(place.meta && {
    meta: Object.fromEntries(
      Object.entries(place.meta).flatMap(([key, value]) =>
        PLACE_DETAILS.some((detail) => detail === key)
          ? [[key, truncateAtCodePoint(withoutSecrets(value), META_LENGTH - 3)]]
          : []
      )
    ),
  }),
  version: place.version,
})

/**
 * The assistant relies on an organization's sources for as long as its stalest evidence lasts, so
 * it stops by itself when listings do.
 */
async function renewFreshness(organizationId: string, signal: AbortSignal): Promise<void> {
  const [stalest] = await db
    .select({ confirmedAt: min(assistantSourceAccount.confirmedAt) })
    .from(assistantSourceAccount)
    .where(eq(assistantSourceAccount.organizationId, organizationId))
  if (!stalest?.confirmedAt) return
  const until = new Date(stalest.confirmedAt.getTime() + EVIDENCE_LIFETIME_MS)
  if (until.getTime() <= Date.now()) return
  await deliverSourceItems(
    organizationId,
    [
      {
        itemId: 'fresh',
        action: 'fresh',
        until: until.toISOString(),
      },
    ],
    signal
  )
}

export const sourceDeliveryOutboxHandlers: OutboxHandlerRegistry = {
  [SOURCE_DELIVERY_EVENT]: async (payload, { signal }) => {
    const parsed = deliverySchema.safeParse(payload)
    if (!parsed.success) {
      /** A withdrawal waits for a Sim that reads it; places go again with the next listing. */
      if (toRecord(payload).kind !== 'forget') throw new OutboxPermanentError(parsed.error.message)
      logger.error('A withdrawal could not be read', { error: parsed.error.message })
      return deferOutboxHandler('A withdrawal could not be read', UNAVAILABLE_RETRY_MS, false)
    }
    const delivery = parsed.data
    try {
      if (delivery.kind === 'places') await deliverPlaces(delivery, signal)
      else {
        const outcomes = await deliverSourceItems(
          delivery.organizationId,
          [
            {
              itemId: 'forget',
              action: 'forget',
              provider: delivery.provider,
              tenant: subjectTokenTenant(delivery.accountToken),
              account: delivery.accountToken,
              observedAt: delivery.observedAt,
            },
          ],
          signal
        )
        /**
         * Refused, nothing was taken back, and nothing else would send it again, unless the
         * organization is gone, and everything it had with it.
         */
        if (outcomes.get('forget') === 'refused') {
          const [stillThere] = await db
            .select({ id: organization.id })
            .from(organization)
            .where(eq(organization.id, delivery.organizationId))
          if (!stillThere) return undefined
          logger.error('The assistant refused a withdrawal')
          return deferOutboxHandler(
            'The assistant refused a withdrawal',
            UNAVAILABLE_RETRY_MS,
            false
          )
        }
      }
    } catch (error) {
      const status = error instanceof SourceDeliveryError ? error.status : undefined
      /**
       * Places are sent again by the next listing, but nothing sends an account's withdrawal again,
       * so it waits out whatever keeps it from the memory, however long that takes, even a refusal
       * that only a fix can end.
       */
      if (delivery.kind === 'forget') {
        logger[status === 400 ? 'error' : 'warn']('The assistant could not take a withdrawal yet', {
          error: getErrorMessage(error),
        })
        return deferOutboxHandler(
          'The assistant could not take a withdrawal yet',
          status === 400 ? UNAVAILABLE_RETRY_MS : FORGET_RETRY_MS,
          false
        )
      }
      if (status === 400) throw new OutboxPermanentError(getErrorMessage(error))
      if (error instanceof SourceDeliveryError && error.isUnavailable)
        return deferOutboxHandler('The assistant does not take sources yet', UNAVAILABLE_RETRY_MS)
      throw error
    }
    return undefined
  },
}
