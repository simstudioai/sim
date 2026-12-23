import { AuditAction, AuditResourceType } from '@sim/audit'
import { db, dbReplica } from '@sim/db'
import {
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthTokenFamily,
  organizationSearchMcpInvocation,
} from '@sim/db/schema'
import { chunkArray } from '@sim/utils/helpers'
import { compareStrings } from '@sim/utils/string'
import { and, asc, eq, gt, gte, inArray, isNotNull, max, sql } from 'drizzle-orm'
import { union } from 'drizzle-orm/pg-core'
import {
  ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS,
  ORGANIZATION_SEARCH_APP_CLIENTS_MAX,
  type OrganizationSearchApp,
} from '@/lib/api/contracts/organization-search-apps'
import { logOAuthLoginsEnded } from '@/lib/auth/oauth-login-end'
import { OAUTH_SEARCH_READ_SCOPE, oauthScopeSatisfies } from '@/lib/auth/oauth-provider'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationSearchAppOperations } from '@/lib/organizations/application/operations'
import { oauthAppOf } from '@/lib/permission-groups/oauth-apps'
import { countedSearchMcpCall } from '@/ee/sim-search/lib/mcp/activity'

const DAY_MS = 86_400_000
/** Registered names shown per app; an app with many installs can carry many. */
const SEARCH_APP_NAMES_MAX = 5
/** Clients one revoke statement names, well under PostgreSQL's bind-parameter limit. */
const REVOKE_CLIENTS_PER_STATEMENT = 1000

const ADMINISTRATOR_ERROR = 'Forbidden - Only organization owners and admins can manage apps'

function organizationMemberIds(organizationId: string) {
  return db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, organizationId))
}

/** One OAuth client the organization's members used with Sim Search or granted it. */
interface SearchAppClient {
  clientId: string
  key: string
  label: string
  name: string | null
  activeMembers: Set<string>
  holders: Set<string>
  lastUsedAt: Date | null
}

function addTo(map: Map<string, Set<string>>, key: string, value: string | null) {
  if (value) map.set(key, (map.get(key) ?? new Set()).add(value))
}

/**
 * What the organization's current members did with OAuth clients: each
 * client's Sim Search use in the last {@link ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS} days,
 * and each consent they hold. A client shows in the listing when a member used
 * it with Sim Search or holds a consent that satisfies `search:read`.
 *
 * Use comes from the replica, like the rest of adoption, because it scans the
 * invocation log. Consents come from the primary, so a revoke shows at once.
 */
async function readMemberClientActivity(organizationId: string) {
  const [used, consents] = await Promise.all([
    dbReplica
      .select({
        clientId: sql<string>`${organizationSearchMcpInvocation.oauthClientId}`,
        userId: sql<string>`${organizationSearchMcpInvocation.userId}`,
        lastUsedAt: max(organizationSearchMcpInvocation.createdAt),
      })
      .from(organizationSearchMcpInvocation)
      .innerJoin(
        member,
        and(
          eq(member.userId, organizationSearchMcpInvocation.userId),
          eq(member.organizationId, organizationSearchMcpInvocation.organizationId)
        )
      )
      .where(
        and(
          eq(organizationSearchMcpInvocation.organizationId, organizationId),
          eq(organizationSearchMcpInvocation.authKind, 'oauth_access_token'),
          isNotNull(organizationSearchMcpInvocation.oauthClientId),
          countedSearchMcpCall(sql`${organizationSearchMcpInvocation.outcome}`),
          gte(
            organizationSearchMcpInvocation.createdAt,
            new Date(Date.now() - ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS * DAY_MS)
          )
        )
      )
      .groupBy(
        organizationSearchMcpInvocation.oauthClientId,
        organizationSearchMcpInvocation.userId
      ),
    db
      .select({ clientId: oauthConsent.clientId, scopes: oauthConsent.scopes })
      .from(oauthConsent)
      .where(inArray(oauthConsent.userId, organizationMemberIds(organizationId))),
  ])

  const lastUsed = new Map<string, Date>()
  for (const { clientId, lastUsedAt } of used) {
    const previous = lastUsed.get(clientId)
    if (lastUsedAt && (!previous || lastUsedAt > previous)) lastUsed.set(clientId, lastUsedAt)
  }
  const shown = [
    ...new Set([
      ...used.map((row) => row.clientId),
      ...consents
        .filter(({ scopes }) => oauthScopeSatisfies(scopes, OAUTH_SEARCH_READ_SCOPE))
        .map((row) => row.clientId),
    ]),
  ].sort(
    (left, right) =>
      (lastUsed.get(right)?.getTime() ?? 0) - (lastUsed.get(left)?.getTime() ?? 0) ||
      compareStrings(left, right)
  )
  return { used, lastUsed, shown }
}

/** The columns of an OAuth client registration that {@link oauthAppOf} reads. */
const clientRegistration = {
  clientId: oauthClient.clientId,
  name: oauthClient.name,
  redirectUris: oauthClient.redirectUris,
}

/**
 * Each OAuth client the organization's current members are connected to, with
 * the member: they hold its consent, a refresh family, or an unexpired access
 * token. The listing counts these as connected and revoking as revoked.
 */
function memberConnections(organizationId: string) {
  const members = organizationMemberIds(organizationId)
  return union(
    db
      .select({ clientId: oauthConsent.clientId, userId: oauthConsent.userId })
      .from(oauthConsent)
      .where(inArray(oauthConsent.userId, members)),
    db
      .select({ clientId: oauthTokenFamily.clientId, userId: oauthTokenFamily.userId })
      .from(oauthTokenFamily)
      .where(inArray(oauthTokenFamily.userId, members)),
    db
      .select({ clientId: oauthAccessToken.clientId, userId: oauthAccessToken.userId })
      .from(oauthAccessToken)
      .where(
        and(inArray(oauthAccessToken.userId, members), gt(oauthAccessToken.expiresAt, new Date()))
      )
  ).as('member_connections')
}

/**
 * The clients the listing shows, each with the app it belongs to. Every
 * install of a command-line app registers its own client, so this reads at
 * most {@link ORGANIZATION_SEARCH_APP_CLIENTS_MAX}, the most recently used
 * first; `truncated` says when there were more. A client's holders are the
 * members {@link memberConnections} finds for it.
 */
async function readSearchAppClients(organizationId: string) {
  const { used, lastUsed, shown } = await readMemberClientActivity(organizationId)
  const clientIds = shown.slice(0, ORGANIZATION_SEARCH_APP_CLIENTS_MAX)
  const truncated = shown.length > clientIds.length
  if (clientIds.length === 0) return { clients: [], truncated }

  const connected = memberConnections(organizationId)
  const [registrations, grants] = await Promise.all([
    db.select(clientRegistration).from(oauthClient).where(inArray(oauthClient.clientId, clientIds)),
    db
      .select({ clientId: connected.clientId, userId: connected.userId })
      .from(connected)
      .where(inArray(connected.clientId, clientIds)),
  ])

  const holders = new Map<string, Set<string>>()
  for (const { clientId, userId } of grants) addTo(holders, clientId, userId)
  const activeMembers = new Map<string, Set<string>>()
  for (const { clientId, userId } of used) addTo(activeMembers, clientId, userId)
  const clients = registrations.map((registration): SearchAppClient => ({
    clientId: registration.clientId,
    ...oauthAppOf(registration),
    name: registration.name,
    activeMembers: activeMembers.get(registration.clientId) ?? new Set(),
    holders: holders.get(registration.clientId) ?? new Set(),
    lastUsedAt: lastUsed.get(registration.clientId) ?? null,
  }))
  return { clients, truncated }
}

/**
 * Every client of the app `key` that the organization's current members are
 * connected to, and those members, with no cap: revoking must reach every
 * install, not just the ones a listing counts. `null` unless one of them is a
 * client the listing shows (`shown`), so revoke can't reach an app no member
 * connected to Sim Search. Resolved in SQL, so no list of clients is bound.
 */
async function resolveAppClients(
  tx: DbTransaction,
  organizationId: string,
  key: string,
  shown: ReadonlySet<string>
) {
  if (shown.size === 0) return null
  const connected = memberConnections(organizationId)
  const app = (
    await tx
      .select({ ...clientRegistration, userId: connected.userId })
      .from(connected)
      .innerJoin(oauthClient, eq(oauthClient.clientId, connected.clientId))
  ).flatMap((connection) => {
    const { label, key: appKey } = oauthAppOf(connection)
    return appKey === key && connection.userId
      ? [{ clientId: connection.clientId, userId: connection.userId, label }]
      : []
  })
  if (!app.some(({ clientId }) => shown.has(clientId))) return null
  return {
    label: app[0].label,
    clientIds: [...new Set(app.map(({ clientId }) => clientId))],
  }
}

/**
 * The apps the organization's current members used with Sim Search in the
 * last {@link ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS} days, or granted Sim Search and still
 * hold, one row per app however many installs it has, most recently used
 * first.
 */
export const listOrganizationSearchApps = defineOrganizationConfigurationUseCase({
  operation: organizationSearchAppOperations.list,
  administratorError: ADMINISTRATOR_ERROR,
  async execute({ input }: { input: { organizationId: string } }) {
    const { clients, truncated } = await readSearchAppClients(input.organizationId)
    const apps = new Map<string, SearchAppClient[]>()
    for (const client of clients) apps.set(client.key, [...(apps.get(client.key) ?? []), client])

    const rows = [...apps.values()].map((group): OrganizationSearchApp => {
      const lastUsedAt = group.reduce<Date | null>(
        (latest, { lastUsedAt: at }) => (at && (!latest || at > latest) ? at : latest),
        null
      )
      return {
        key: group[0].key,
        label: group[0].label,
        names: [...new Set(group.flatMap(({ name }) => (name?.trim() ? [name.trim()] : [])))]
          .sort(compareStrings)
          .slice(0, SEARCH_APP_NAMES_MAX),
        activeMembers: new Set(group.flatMap((client) => [...client.activeMembers])).size,
        connectedMembers: new Set(group.flatMap((client) => [...client.holders])).size,
        lastUsedAt: lastUsedAt?.toISOString() ?? null,
      }
    })
    rows.sort(
      (left, right) =>
        compareStrings(right.lastUsedAt ?? '', left.lastUsedAt ?? '') ||
        compareStrings(left.label, right.label)
    )
    return { apps: rows, truncated }
  },
})

/**
 * Signs the organization's current members out of some OAuth clients: their
 * consent (so the next sign-in asks again), their refresh families (so a
 * client can't mint another access token), and their access tokens, expired
 * or not (so the ones it holds stop working). Each statement names at most
 * {@link REVOKE_CLIENTS_PER_STATEMENT} clients. Returns the members and
 * clients whose live grants this call removed, so a revoke racing another
 * reports only its own, and how many logins it deleted. Consents are locked
 * before families, the order refresh takes them in.
 */
async function revokeClientGrants(
  tx: DbTransaction,
  clientIds: string[],
  organizationId: string
): Promise<{ members: Set<string>; clients: Set<string>; endedLogins: number }> {
  const members = organizationMemberIds(organizationId)
  const now = new Date()
  const revoked = { members: new Set<string>(), clients: new Set<string>() }
  let endedLogins = 0
  for (const batch of chunkArray(clientIds, REVOKE_CLIENTS_PER_STATEMENT)) {
    await tx
      .select({ id: oauthConsent.id })
      .from(oauthConsent)
      .where(and(inArray(oauthConsent.clientId, batch), inArray(oauthConsent.userId, members)))
      .orderBy(asc(oauthConsent.id))
      .for('update')
    const families = await tx
      .delete(oauthTokenFamily)
      .where(
        and(inArray(oauthTokenFamily.clientId, batch), inArray(oauthTokenFamily.userId, members))
      )
      .returning({ userId: oauthTokenFamily.userId, clientId: oauthTokenFamily.clientId })
    endedLogins += families.length
    const consents = await tx
      .delete(oauthConsent)
      .where(and(inArray(oauthConsent.clientId, batch), inArray(oauthConsent.userId, members)))
      .returning({ userId: oauthConsent.userId, clientId: oauthConsent.clientId })
    const tokens = await tx
      .delete(oauthAccessToken)
      .where(
        and(inArray(oauthAccessToken.clientId, batch), inArray(oauthAccessToken.userId, members))
      )
      .returning({
        userId: oauthAccessToken.userId,
        clientId: oauthAccessToken.clientId,
        expiresAt: oauthAccessToken.expiresAt,
      })
    const live = [...consents, ...families, ...tokens.filter(({ expiresAt }) => expiresAt > now)]
    for (const { userId, clientId } of live) {
      if (!userId) continue
      revoked.members.add(userId)
      revoked.clients.add(clientId)
    }
  }
  return { ...revoked, endedLogins }
}

/**
 * Signs every current member out of one app, every install of it, however many
 * installs past the listing's cap. Only an app the listing shows can be
 * revoked. It ends every grant members gave those clients, Sim Search or not,
 * since a grant can't be split; the registrations, shared beyond the
 * organization, are kept. Clients are resolved and revoked in one transaction,
 * so a refused revoke changes nothing. A grant a member gives while the revoke
 * runs may outlast it, as if given just after; revoking again removes it, and
 * OAuth App Access in the member's permission group is what keeps an app out
 * for good. Sim Search use comes from the replica, so it is read before.
 */
export const revokeOrganizationSearchApp = defineOrganizationConfigurationUseCase({
  operation: organizationSearchAppOperations.revoke,
  administratorError: ADMINISTRATOR_ERROR,
  async execute({ input }: { input: { organizationId: string; key: string } }) {
    const { organizationId, key } = input
    const shown = new Set((await readMemberClientActivity(organizationId)).shown)
    const ended = { logins: 0 }
    const result = await db.transaction(async (tx) => {
      const app = await resolveAppClients(tx, organizationId, key, shown)
      if (!app) {
        throw new OrchestrationError(
          'not_found',
          'No member of this organization has connected this app to Sim Search'
        )
      }
      const revoked = await revokeClientGrants(tx, app.clientIds, organizationId)
      // Another admin's revoke of the same app committed first.
      if (revoked.members.size === 0) {
        throw new OrchestrationError('not_found', `${app.label} was already revoked`)
      }
      ended.logins = revoked.endedLogins
      return {
        key,
        label: app.label,
        revokedMembers: revoked.members.size,
        revokedClients: revoked.clients.size,
      }
    })
    logOAuthLoginsEnded('revoked_by_organization', ended.logins)
    return result
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.OAUTH_APP_REVOKED,
    resourceType: AuditResourceType.OAUTH_CLIENT,
    resourceId: result.key,
    resourceName: result.label,
    description: `Revoked ${result.label}'s access for ${result.revokedMembers} member${result.revokedMembers === 1 ? '' : 's'}`,
    metadata: {
      appKey: result.key,
      revokedClients: result.revokedClients,
      revokedMembers: result.revokedMembers,
    },
  }),
})
