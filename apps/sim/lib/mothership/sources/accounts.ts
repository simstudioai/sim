import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceObservation,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  user,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  OrganizationMembershipNotFoundError,
  requireOrganizationSubjectMembership,
} from '@/lib/core/application/organization-authorization'
import { LIVE_ENROLLMENT_STATUSES } from '@/lib/credential-groups/credentials'
import { getOwnOrganizationManagedOAuthCredentials } from '@/lib/credentials/organization-managed'
import type { DbOrTx } from '@/lib/db/types'
import { NO_TENANT_SEGMENT, subjectToken } from '@/lib/knowledge/access/tokens'
import {
  canHaveSources,
  isSourcesKnownEnabled,
  mayCrawlPersonalAccounts,
} from '@/lib/mothership/sources/availability'
import { enqueueSourceDelivery, isForgetPending } from '@/lib/mothership/sources/delivery'
import { dropObservations } from '@/lib/mothership/sources/items'
import {
  SOURCE_PROVIDERS,
  sourceProvider,
  sourceProviderForCredential,
} from '@/lib/mothership/sources/providers'
import type { SourceProvider } from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantSourceAccounts')

export type SourceAccountRow = typeof assistantSourceAccount.$inferSelect

const SWEEP_LIMIT = 500
const OBSERVATIONS_AT_ONCE = 5_000
/** The most people whose accounts one sweep binds the crawler to; the next sweep goes on. */
const PEOPLE_PER_SWEEP = 100

/** Accounts that are over, or that their owner keeps the crawler from, are left alone. */
const ENDED: SourceAccountRow['status'][] = ['withdrawn', 'opted_out']

/**
 * An account as it is now, while it is still the one found before: active, with the same epoch,
 * which an opt-out or withdrawal changes. The lock holds one off until the transaction ends, so what
 * the transaction records is cleared after the account's forget rather than left past it.
 */
export async function lockFoundAccount(
  tx: DbOrTx,
  { id, epoch, accountToken }: Pick<SourceAccountRow, 'id' | 'epoch' | 'accountToken'>
): Promise<SourceAccountRow | undefined> {
  const [row] = await tx
    .select()
    .from(assistantSourceAccount)
    .where(
      and(
        eq(assistantSourceAccount.id, id),
        eq(assistantSourceAccount.status, 'active'),
        eq(assistantSourceAccount.epoch, epoch),
        eq(assistantSourceAccount.accountToken, accountToken)
      )
    )
    .for('share')
  return row
}

/**
 * Takes back all the crawler found with an account. It stops counting at once, here and in the
 * assistant's memory; {@link clearObservations} removes what it was seen to have. A paused account
 * is listed anew when its connection works again, a withdrawn one is over, and an opted-out one
 * waits for its owner.
 */
export async function withdrawAccount(
  tx: DbOrTx,
  {
    id,
    organizationId,
    provider,
    accountToken,
  }: Pick<SourceAccountRow, 'id' | 'organizationId' | 'provider' | 'accountToken'>,
  status: 'paused' | 'withdrawn' | 'opted_out',
  /** A listing withdraws only while its lease holds: past it, the account is another's to judge. */
  heldWith?: string | null
): Promise<void> {
  const [withdrawn] = await tx
    .update(assistantSourceAccount)
    .set({
      status,
      epoch: generateId(),
      confirmedAt: null,
      syncState: null,
      heldRunId: null,
    })
    .where(
      and(
        eq(assistantSourceAccount.id, id),
        notInArray(assistantSourceAccount.status, ENDED),
        heldWith === undefined ? undefined : eq(assistantSourceAccount.leaseToken, heldWith ?? '')
      )
    )
    .returning({ id: assistantSourceAccount.id })
  if (withdrawn)
    await enqueueSourceDelivery(tx, { kind: 'forget', organizationId, provider, accountToken })
}

/**
 * Removes what an account that no longer counts was seen to have, a part at a time so that nobody
 * else's listing waits long. A withdrawn account goes with the last of it. False when time ran out.
 */
export async function clearObservations(accountId: string, stopAt: number): Promise<boolean> {
  for (;;) {
    const left = await db.transaction(async (tx) => {
      const [account] = await tx
        .select({ status: assistantSourceAccount.status })
        .from(assistantSourceAccount)
        .where(eq(assistantSourceAccount.id, accountId))
        .for('update')
      if (!account || account.status === 'active') return 0
      const dropped = await dropObservations(tx, accountId, {
        forgotten: true,
        limit: OBSERVATIONS_AT_ONCE,
      })
      if (!dropped && account.status === 'withdrawn')
        await tx.delete(assistantSourceAccount).where(eq(assistantSourceAccount.id, accountId))
      return dropped
    })
    if (!left) return true
    if (Date.now() > stopAt) return false
  }
}

/**
 * Whether the crawler may still use the account, and whether it has to be reconnected first. The
 * connection must also still be the same account at the provider.
 */
export async function accountStanding(
  account: SourceAccountRow
): Promise<'ready' | 'disconnected' | 'withdrawn'> {
  const { organizationId, userId, credentialId } = account
  if (!userId || !credentialId || !(await mayBindPersonalAccounts(userId, organizationId)))
    return 'withdrawn'
  const [own] = await getOwnOrganizationManagedOAuthCredentials({
    organizationId,
    userId,
    credentialId,
    includeExpired: true,
  })
  if (!own || (await credentialToken(credentialId)) !== account.accountToken) return 'withdrawn'
  return needsReconnect(own, sourceProvider(account.provider)) ? 'disconnected' : 'ready'
}

/** Whether a connection has to be authorized again, as one that lost a scope the crawler needs. */
const needsReconnect = (
  own: { needsReauth: boolean; scopes: readonly string[] },
  provider: SourceProvider | undefined
): boolean =>
  own.needsReauth || !(provider?.requiredScopes ?? []).every((scope) => own.scopes.includes(scope))

/**
 * Whether the crawler may use someone's own connections. A crawl runs with nobody acting, so an
 * access grant, which counts only while its holder acts, does not let it.
 */
export async function mayBindPersonalAccounts(
  userId: string,
  organizationId: string
): Promise<boolean> {
  try {
    await requireOrganizationSubjectMembership(
      userId,
      organizationId,
      'member',
      'credentials.personal',
      false
    )
    return true
  } catch (error) {
    if (
      error instanceof ForbiddenOperationError ||
      error instanceof OrganizationMembershipNotFoundError
    )
      return false
    throw error
  }
}

/** The access token that names the provider account behind a connection. */
export async function credentialToken(credentialId: string): Promise<string | null> {
  const [row] = await db
    .select({
      providerId: credential.providerId,
      providerTenantId: credential.providerTenantId,
      providerSubjectId: credential.providerSubjectId,
    })
    .from(credential)
    .where(eq(credential.id, credentialId))
  return row?.providerSubjectId ? subjectToken(row) : null
}

/**
 * A connection its owner could use now or after authorizing it again, in an organization they are
 * still in: `isManagedCredentialGroupBindingLive` for many accounts at once.
 */
const connected = sql`EXISTS (
  SELECT 1 FROM ${credential}
  JOIN ${credentialGroupEnrollment}
    ON ${credentialGroupEnrollment.id} = ${credential.credentialGroupEnrollmentId}
  JOIN ${credentialGroup} ON ${credentialGroup.id} = ${credentialGroupEnrollment.credentialGroupId}
  JOIN ${member} ON ${member.userId} = ${assistantSourceAccount.userId}
    AND ${member.organizationId} = ${assistantSourceAccount.organizationId}
  WHERE ${credential.id} = ${assistantSourceAccount.credentialId}
    AND ${credential.managedOauthStatus} <> 'revoked'
    AND ${credentialGroup.status} = 'active'
    AND ${inArray(credentialGroupEnrollment.status, [...LIVE_ENROLLMENT_STATUSES])}
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(${credentialGroup.options}) AS option
      WHERE option->>'id' = ${credential.credentialGroupOptionId} AND option->>'status' = 'active'
    )
)`

/**
 * Withdraws the accounts whose owner left, or whose connection was removed, revoked or turned off,
 * and clears up after those that no longer count. Looking for them here covers every way that can
 * happen, and none of those has to know about this feature.
 */
export async function sweepAccounts(stopAt: number): Promise<number> {
  const orphans = await db
    .select({
      id: assistantSourceAccount.id,
      organizationId: assistantSourceAccount.organizationId,
      provider: assistantSourceAccount.provider,
      accountToken: assistantSourceAccount.accountToken,
    })
    .from(assistantSourceAccount)
    .where(and(notInArray(assistantSourceAccount.status, ENDED), sql`NOT ${connected}`))
    .limit(SWEEP_LIMIT)
  for (const account of orphans)
    await db.transaction((tx) => withdrawAccount(tx, account, 'withdrawn'))
  /** An opt-out whose owner is gone is nobody's choice, and would keep the account from others. */
  await db
    .delete(assistantSourceAccount)
    .where(
      and(eq(assistantSourceAccount.status, 'opted_out'), isNull(assistantSourceAccount.userId))
    )
  if (orphans.length)
    logger.info('Withdrew accounts that are no longer connected', { count: orphans.length })

  /** An organization that blocks personal connections has none of its accounts used, at once. */
  const organizations = await db
    .select({ organizationId: assistantSourceAccount.organizationId })
    .from(assistantSourceAccount)
    .where(notInArray(assistantSourceAccount.status, ENDED))
    .groupBy(assistantSourceAccount.organizationId)
    .orderBy(sql`random()`)
    .limit(SWEEP_LIMIT)
  let blocked = 0
  for (const { organizationId } of organizations) {
    if (Date.now() > stopAt) break
    /** One organization that cannot be looked at now holds up none of the others, nor the sweep. */
    const isAllowed = await mayCrawlPersonalAccounts(organizationId).catch((error: unknown) => {
      logger.warn('Could not tell whether an organization blocks personal connections', {
        organizationId,
        error: getErrorMessage(error),
      })
      return true
    })
    if (isAllowed) continue
    const accounts = await db
      .select({
        id: assistantSourceAccount.id,
        organizationId: assistantSourceAccount.organizationId,
        provider: assistantSourceAccount.provider,
        accountToken: assistantSourceAccount.accountToken,
      })
      .from(assistantSourceAccount)
      .where(
        and(
          eq(assistantSourceAccount.organizationId, organizationId),
          notInArray(assistantSourceAccount.status, ENDED)
        )
      )
    for (const account of accounts)
      await db.transaction((tx) => withdrawAccount(tx, account, 'withdrawn'))
    blocked += accounts.length
  }
  if (blocked)
    logger.info('Withdrew accounts of organizations that block personal connections', {
      count: blocked,
    })

  const leftovers = await db
    .select({ id: assistantSourceAccount.id })
    .from(assistantSourceAccount)
    .where(
      or(
        eq(assistantSourceAccount.status, 'withdrawn'),
        and(
          inArray(assistantSourceAccount.status, ['paused', 'opted_out']),
          sql`EXISTS (SELECT 1 FROM ${assistantSourceObservation}
            WHERE ${assistantSourceObservation.accountId} = ${assistantSourceAccount.id})`
        )
      )
    )
    .limit(SWEEP_LIMIT)
  for (const { id } of leftovers) if (!(await clearObservations(id, stopAt))) break
  return orphans.length + blocked
}

/**
 * The access tokens of the accounts the crawler is bound to that a reader reaches through a
 * connection of their own that works now. The crawler keeps one row for a provider account, whoever's
 * connection it uses, so the row is matched by the account, not by its owner.
 */
export async function readerAccountTokens(
  userId: string,
  organizationId: string
): Promise<string[]> {
  /** Someone kept from personal connections reads through none of them. */
  if (!(await mayBindPersonalAccounts(userId, organizationId))) return []
  const connections = await liveConnections(userId, organizationId)
  if (!connections.length) return []
  /** Read on every turn, so only the tokens. */
  const rows = await db
    .select({ accountToken: assistantSourceAccount.accountToken })
    .from(assistantSourceAccount)
    .where(boundTo(organizationId, connections))
  return rows.map(({ accountToken }) => accountToken)
}

/** The accounts the crawler is bound to that some connections name. */
const boundTo = (organizationId: string, connections: Array<{ accountToken: string }>) =>
  and(
    eq(assistantSourceAccount.organizationId, organizationId),
    inArray(
      assistantSourceAccount.accountToken,
      connections.map(({ accountToken }) => accountToken)
    ),
    eq(assistantSourceAccount.status, 'active')
  )

/**
 * The accounts the crawler is bound to that a person reaches through a connection of their own that
 * works now, each with that connection, whoever's connection the crawler uses.
 */
export async function reachedAccounts(
  userId: string,
  organizationId: string
): Promise<Array<{ account: SourceAccountRow; credentialId: string }>> {
  if (!(await mayBindPersonalAccounts(userId, organizationId))) return []
  const connections = await liveConnections(userId, organizationId)
  if (!connections.length) return []
  const rows = await db
    .select()
    .from(assistantSourceAccount)
    .where(boundTo(organizationId, connections))
    .orderBy(asc(assistantSourceAccount.id))
  return rows.flatMap((account) => {
    const own = connections.find(({ accountToken }) => accountToken === account.accountToken)
    return own ? [{ account, credentialId: own.credentialId }] : []
  })
}

/** A person's own connections that work now, in one organization, with the account each names. */
async function liveConnections(
  userId: string,
  organizationId: string
): Promise<Array<{ credentialId: string; accountToken: string }>> {
  return db
    .select({ credentialId: credential.id, accountToken: sql<string>`${tokenOfCredential}` })
    .from(credential)
    .where(
      and(
        eq(credential.organizationId, organizationId),
        eq(credential.createdBy, userId),
        LIVE_CONNECTION
      )
    )
    .orderBy(asc(credential.id))
}

/** Whether a person still reaches an account through a connection of their own that works. */
export async function reachesAccount(
  userId: string,
  organizationId: string,
  accountToken: string
): Promise<boolean> {
  return (await liveConnections(userId, organizationId)).some(
    (connection) => connection.accountToken === accountToken
  )
}

/** The token of each connection that names its provider account; one that cannot is left out. */
async function tokensOf(credentialIds: string[]): Promise<Map<string, string>> {
  if (!credentialIds.length) return new Map()
  const rows = await db
    .select({
      id: credential.id,
      providerId: credential.providerId,
      providerTenantId: credential.providerTenantId,
      providerSubjectId: credential.providerSubjectId,
    })
    .from(credential)
    .where(inArray(credential.id, credentialIds))
  return new Map(
    rows.flatMap((row) => {
      try {
        return row.providerSubjectId ? [[row.id, subjectToken(row)] as const] : []
      } catch {
        return []
      }
    })
  )
}

/**
 * A person's organization accounts the crawler could use, with the row, if any, of each. A row is
 * the provider account's, whoever's connection made it, so an opt-out follows the account to a new
 * connection.
 */
export async function ownSourceAccounts(userId: string, organizationId: string) {
  const credentials = (
    await getOwnOrganizationManagedOAuthCredentials({
      organizationId,
      userId,
      includeExpired: true,
    })
  ).flatMap((own) => {
    const provider = sourceProviderForCredential(own.providerId)
    return provider ? [{ own, provider }] : []
  })
  const tokens = await tokensOf(credentials.map(({ own }) => own.id))
  const rows = tokens.size
    ? await db
        .select()
        .from(assistantSourceAccount)
        .where(
          and(
            eq(assistantSourceAccount.organizationId, organizationId),
            inArray(assistantSourceAccount.accountToken, [...tokens.values()]),
            ne(assistantSourceAccount.status, 'withdrawn')
          )
        )
    : []
  return credentials.map(({ own, provider }) => {
    const accountToken = tokens.get(own.id) ?? null
    return {
      credentialId: own.id,
      displayName: own.displayName,
      provider,
      accountToken,
      needsReconnect: needsReconnect(own, provider),
      account: accountToken ? rows.find((row) => row.accountToken === accountToken) : undefined,
    }
  })
}

type AccountValues = Pick<
  SourceAccountRow,
  'organizationId' | 'userId' | 'credentialId' | 'provider' | 'accountToken'
>

/** Binds the crawler to an account, unless another of the organization's rows already has it. */
export async function bindAccount(values: AccountValues): Promise<SourceAccountRow | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(assistantSourceAccount)
      .values({ id: generateId(), ...values, epoch: generateId() })
      .onConflictDoNothing()
      .returning()
    /** The memory hears of the account before anything the crawler finds with it. */
    if (row)
      await enqueueSourceDelivery(tx, { kind: 'places', accountId: row.id, runId: generateId() })
    return row
  })
}

/**
 * Keeps the crawler from an account until it is turned back on: what it found with the account is
 * taken back, and the opt-out stays with the account through a reconnect. A row another member's
 * connection made stays theirs.
 */
export async function optOutAccount(values: AccountValues): Promise<string> {
  /** A withdrawn row can be cleared away between the two steps, so a second try finds none. */
  for (let attempt = 0; ; attempt++) {
    const id = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(assistantSourceAccount)
        .values({ id: generateId(), ...values, epoch: generateId(), status: 'opted_out' })
        .onConflictDoNothing()
        .returning({ id: assistantSourceAccount.id })
      if (created) return created.id
      const [row] = await tx
        .select()
        .from(assistantSourceAccount)
        .where(
          and(
            eq(assistantSourceAccount.organizationId, values.organizationId),
            eq(assistantSourceAccount.accountToken, values.accountToken)
          )
        )
        .for('update')
      if (!row) return undefined
      if (row.status === 'active' || row.status === 'paused')
        await withdrawAccount(tx, row, 'opted_out')
      const isTheirs = row.userId !== null && row.userId !== values.userId
      /** One already withdrawn has had its withdrawal sent, and now stays for the opt-out. */
      await tx
        .update(assistantSourceAccount)
        .set({
          status: 'opted_out',
          ...(!isTheirs && { userId: values.userId, credentialId: values.credentialId }),
        })
        .where(eq(assistantSourceAccount.id, row.id))
      return row.id
    })
    if (id) return id
    if (attempt) throw new Error('The account could not be opted out')
  }
}

/**
 * Binds the crawler again to an account opted out, once that has been cleared. Its owner turns it
 * back on, and it stays theirs, through the connection they turned it on with. Another member who
 * reaches the account takes it over only from an owner who no longer does.
 */
export async function optInAccount(
  accountId: string,
  owner: string | null,
  { userId, credentialId }: { userId: string; credentialId: string }
): Promise<SourceAccountRow | undefined> {
  return db.transaction(async (tx) => {
    /** A listing still running from before the opt-out has no claim on it any longer. */
    const [row] = await tx
      .update(assistantSourceAccount)
      .set({
        status: 'active',
        userId,
        credentialId,
        epoch: generateId(),
        nextSyncAt: new Date(),
        failureCount: 0,
        syncState: null,
        leaseToken: null,
        leaseExpiresAt: null,
      })
      .where(
        and(
          eq(assistantSourceAccount.id, accountId),
          eq(assistantSourceAccount.status, 'opted_out'),
          owner === null
            ? isNull(assistantSourceAccount.userId)
            : eq(assistantSourceAccount.userId, owner)
        )
      )
      .returning()
    if (row)
      await enqueueSourceDelivery(tx, { kind: 'places', accountId: row.id, runId: generateId() })
    return row
  })
}

/**
 * Binds the crawler to each of a person's accounts it may use and is not bound to, except those
 * opted out. Says how many it bound, and whether one waits only for its withdrawal to go out.
 */
async function bindOwnAccounts(
  userId: string,
  organizationId: string
): Promise<{ bound: number; isWaiting: boolean }> {
  const result = { bound: 0, isWaiting: false }
  if (!(await mayBindPersonalAccounts(userId, organizationId))) return result
  for (const own of await ownSourceAccounts(userId, organizationId)) {
    const { account, accountToken, credentialId, provider } = own
    if (account || own.needsReconnect || !accountToken) continue
    /** Bound again only once the withdrawal of what it found before has gone out. */
    if (await isForgetPending(organizationId, accountToken)) {
      result.isWaiting = true
      continue
    }
    const row = await bindAccount({
      organizationId,
      userId,
      credentialId,
      provider: provider.key,
      accountToken,
    })
    if (row) result.bound++
  }
  return result
}

const tokenOfCredential = sql`'s:' || ${credential.providerId} || ':'
  || coalesce(nullif(${credential.providerTenantId}, ''), ${NO_TENANT_SEGMENT})
  || ':' || ${credential.providerSubjectId}`

/** The account's connection is still that account at the provider, not reconnected as another. */
export const IS_SAME_ACCOUNT = sql`EXISTS (SELECT 1 FROM ${credential}
  WHERE ${credential.id} = ${assistantSourceAccount.credentialId}
    AND ${tokenOfCredential} = ${assistantSourceAccount.accountToken})`

/**
 * A connection that works now, in an organization its owner is still in, with a verified address:
 * what {@link getOwnOrganizationManagedOAuthCredentials} asks of one person's, for everyone's. A
 * reader is counted by one only while it works, since one waiting to be connected again may have
 * lost what it saw.
 */
const LIVE_CONNECTION = and(
  isNotNull(credential.organizationId),
  isNull(credential.workspaceId),
  isNotNull(credential.createdBy),
  isNotNull(credential.providerSubjectId),
  eq(credential.type, 'managed_oauth'),
  eq(credential.managedOauthStatus, 'active'),
  /** With the scopes its provider's listing and reads need. */
  or(
    ...Object.values(SOURCE_PROVIDERS).map(({ credentialProviderId, requiredScopes }) =>
      and(
        eq(credential.providerId, credentialProviderId),
        requiredScopes?.length
          ? sql`${credential.grantedScopes} @> ARRAY[${sql.join(
              requiredScopes.map((scope) => sql`${scope}`),
              sql`, `
            )}]::text[]`
          : undefined
      )
    )
  ),
  sql`EXISTS (
    SELECT 1 FROM ${credentialGroupEnrollment}
    JOIN ${credentialGroup} ON ${credentialGroup.id} = ${credentialGroupEnrollment.credentialGroupId}
    JOIN ${member} ON ${member.userId} = ${credential.createdBy}
      AND ${member.organizationId} = ${credential.organizationId}
    JOIN ${user} ON ${user.id} = ${credential.createdBy}
    WHERE ${credentialGroupEnrollment.id} = ${credential.credentialGroupEnrollmentId}
      AND ${credentialGroupEnrollment.userId} = ${credential.createdBy}
      AND ${credentialGroup.organizationId} = ${credential.organizationId}
      AND ${user.emailVerified}
      AND ${credentialGroup.status} = 'active'
      AND ${inArray(credentialGroupEnrollment.status, [...LIVE_ENROLLMENT_STATUSES])}
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(${credentialGroup.options}) AS option
        WHERE option->>'id' = ${credential.credentialGroupOptionId}
          AND option->>'status' = 'active'
      )
  )`
)

/** What {@link bindOwnAccounts} asks of one connection before the crawler is bound to it. */
const BINDABLE = and(
  LIVE_CONNECTION,
  /** Bound already, opted out, or still being cleared: any row for the provider account. */
  sql`NOT EXISTS (SELECT 1 FROM ${assistantSourceAccount}
    WHERE ${assistantSourceAccount.organizationId} = ${credential.organizationId}
      AND ${assistantSourceAccount.accountToken} = ${tokenOfCredential})`
)

/**
 * People whose accounts could not be bound, such as those kept from personal connections, are
 * not asked about again for a while, so they do not take the places of those who can be.
 */
const unbindable = new LRUCache<string, true>({ max: 100_000, ttl: 60 * 60_000 })

/**
 * Binds the crawler to the organization accounts it may use that nobody opted out, in the
 * organizations that have it on, a few people at a time.
 */
export async function bindEligibleAccounts(stopAt: number): Promise<number> {
  if (!canHaveSources()) return 0
  /** Few have it on, so which do is settled before asking what {@link BINDABLE} does of each account. */
  const organizations = await db
    .selectDistinct({ id: credential.organizationId })
    .from(credential)
    .where(
      and(
        isNotNull(credential.organizationId),
        eq(credential.type, 'managed_oauth'),
        eq(credential.managedOauthStatus, 'active')
      )
    )
  const enabled: string[] = []
  for (const { id } of organizations) if (id && (await isSourcesKnownEnabled(id))) enabled.push(id)
  if (!enabled.length) return 0
  const candidates = await db
    .select({ organizationId: credential.organizationId, userId: credential.createdBy })
    .from(credential)
    .where(and(BINDABLE, inArray(credential.organizationId, enabled)))
    .groupBy(credential.organizationId, credential.createdBy)
    .orderBy(sql`random()`)
    .limit(PEOPLE_PER_SWEEP * 5)
  const people = candidates
    .flatMap(({ organizationId, userId }) =>
      organizationId && userId && !unbindable.has(`${organizationId}:${userId}`)
        ? [{ organizationId, userId }]
        : []
    )
    .slice(0, PEOPLE_PER_SWEEP)
  let bound = 0
  for (const { organizationId, userId } of people) {
    if (Date.now() > stopAt) break
    try {
      const own = await bindOwnAccounts(userId, organizationId)
      if (!own.bound && !own.isWaiting) unbindable.set(`${organizationId}:${userId}`, true)
      bound += own.bound
    } catch (error) {
      logger.error('Could not bind the crawler to an account', {
        organizationId,
        userId,
        error: getErrorMessage(error),
      })
    }
  }
  if (bound) logger.info('Bound the crawler to accounts', { count: bound })
  return bound
}
