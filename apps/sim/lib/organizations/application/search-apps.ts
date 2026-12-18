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
import { compareStrings } from '@sim/utils/string'
import { and, eq, gt, gte, inArray, isNotNull, max, type SQLWrapper, sql } from 'drizzle-orm'
import {
  ORGANIZATION_SEARCH_APP_CLIENTS_MAX,
  type OrganizationSearchApp,
} from '@/lib/api/contracts/organization-search-apps'
import { OAUTH_SEARCH_READ_SCOPE, oauthScopeSatisfies } from '@/lib/auth/oauth-provider'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { countedSearchMcpCall } from '@/lib/knowledge/mcp/activity'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationSearchAppOperations } from '@/lib/organizations/application/operations'
import { oauthAppOf } from '@/lib/permission-groups/oauth-apps'

/** How far back an app's use with Sim Search counts toward the listing. */
const SEARCH_APP_ACTIVITY_DAYS = 90
const DAY_MS = 86_400_000
/** Registered names shown per app; an app with many installs can carry many. */
const SEARCH_APP_NAMES_MAX = 5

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
 * client's Sim Search use in the last {@link SEARCH_APP_ACTIVITY_DAYS} days,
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
            new Date(Date.now() - SEARCH_APP_ACTIVITY_DAYS * DAY_MS)
          )
        )
      )
      .groupBy(
        organizationSearchMcpInvocation.oauthClientId,
        organizationSearchMcpInvocation.userId
      ),
    db
      .select({
        clientId: oauthConsent.clientId,
        userId: oauthConsent.userId,
        scopes: oauthConsent.scopes,
      })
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
  return { used, consents, lastUsed, shown }
}

function readClientRegistrations(clientIds: string[]) {
  return db
    .select({
      clientId: oauthClient.clientId,
      name: oauthClient.name,
      redirectUris: oauthClient.redirectUris,
    })
    .from(oauthClient)
    .where(inArray(oauthClient.clientId, clientIds))
}

/**
 * The clients the listing shows, each with the app it belongs to. Every
 * install of a command-line app registers its own client, so this reads at
 * most {@link ORGANIZATION_SEARCH_APP_CLIENTS_MAX}, the most recently used
 * first; `truncated` says when there were more. A member holds a client while
 * they have its consent, a refresh family, or an unexpired access token,
 * which is exactly what revoking removes.
 */
async function readSearchAppClients(organizationId: string) {
  const { used, consents, lastUsed, shown } = await readMemberClientActivity(organizationId)
  const clientIds = shown.slice(0, ORGANIZATION_SEARCH_APP_CLIENTS_MAX)
  const truncated = shown.length > clientIds.length
  if (clientIds.length === 0) return { clients: [], truncated }

  const members = organizationMemberIds(organizationId)
  const listed = new Set(clientIds)
  const [registrations, families, tokens] = await Promise.all([
    readClientRegistrations(clientIds),
    db
      .selectDistinct({ clientId: oauthTokenFamily.clientId, userId: oauthTokenFamily.userId })
      .from(oauthTokenFamily)
      .where(
        and(
          inArray(oauthTokenFamily.clientId, clientIds),
          inArray(oauthTokenFamily.userId, members)
        )
      ),
    db
      .selectDistinct({ clientId: oauthAccessToken.clientId, userId: oauthAccessToken.userId })
      .from(oauthAccessToken)
      .where(
        and(
          inArray(oauthAccessToken.clientId, clientIds),
          inArray(oauthAccessToken.userId, members),
          gt(oauthAccessToken.expiresAt, new Date())
        )
      ),
  ])

  const holders = new Map<string, Set<string>>()
  for (const { clientId, userId } of [...consents, ...families, ...tokens]) {
    if (listed.has(clientId)) addTo(holders, clientId, userId)
  }
  const activeMembers = new Map<string, Set<string>>()
  for (const { clientId, userId } of used) addTo(activeMembers, clientId, userId)
  const clients = registrations.map(
    (registration): SearchAppClient => ({
      clientId: registration.clientId,
      ...oauthAppOf(registration),
      name: registration.name,
      activeMembers: activeMembers.get(registration.clientId) ?? new Set(),
      holders: holders.get(registration.clientId) ?? new Set(),
      lastUsedAt: lastUsed.get(registration.clientId) ?? null,
    })
  )
  return { clients, truncated }
}

/**
 * Every client of the app `key` that the organization's current members used
 * with Sim Search or hold a consent, refresh family or access token for, with
 * no cap: revoking must reach every install, not just the ones a listing
 * counts. `null` unless the listing would show the app, so revoke can't reach
 * an app no member connected to Sim Search.
 */
async function resolveAppClients(organizationId: string, key: string) {
  const members = organizationMemberIds(organizationId)
  const [{ consents, shown }, families, tokens] = await Promise.all([
    readMemberClientActivity(organizationId),
    db
      .selectDistinct({ clientId: oauthTokenFamily.clientId })
      .from(oauthTokenFamily)
      .where(inArray(oauthTokenFamily.userId, members)),
    db
      .selectDistinct({ clientId: oauthAccessToken.clientId })
      .from(oauthAccessToken)
      .where(inArray(oauthAccessToken.userId, members)),
  ])
  const clientIds = [
    ...new Set([...shown, ...[...consents, ...families, ...tokens].map((row) => row.clientId)]),
  ]
  if (clientIds.length === 0) return null
  const app = (await readClientRegistrations(clientIds))
    .map((registration) => ({ clientId: registration.clientId, ...oauthAppOf(registration) }))
    .filter((client) => client.key === key)
  const isShown = new Set(shown)
  if (!app.some(({ clientId }) => isShown.has(clientId))) return null
  return { label: app[0].label, clientIds: app.map(({ clientId }) => clientId) }
}

/**
 * The apps the organization's current members used with Sim Search in the
 * last {@link SEARCH_APP_ACTIVITY_DAYS} days, or granted Sim Search and still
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
 * Signs the members `memberIdsQuery` selects out of some OAuth clients: their
 * consent (so the next sign-in asks again), their refresh families (so a
 * client can't mint another access token), and their access tokens (so the
 * ones it holds stop working). Counts the members and clients it removed
 * anything for.
 */
async function revokeClientGrants(
  tx: DbTransaction,
  clientIds: string[],
  memberIdsQuery: SQLWrapper
) {
  const consents = await tx
    .delete(oauthConsent)
    .where(
      and(inArray(oauthConsent.clientId, clientIds), inArray(oauthConsent.userId, memberIdsQuery))
    )
    .returning({ clientId: oauthConsent.clientId, userId: oauthConsent.userId })
  const families = await tx
    .delete(oauthTokenFamily)
    .where(
      and(
        inArray(oauthTokenFamily.clientId, clientIds),
        inArray(oauthTokenFamily.userId, memberIdsQuery)
      )
    )
    .returning({ clientId: oauthTokenFamily.clientId, userId: oauthTokenFamily.userId })
  const tokens = await tx
    .delete(oauthAccessToken)
    .where(
      and(
        inArray(oauthAccessToken.clientId, clientIds),
        inArray(oauthAccessToken.userId, memberIdsQuery)
      )
    )
    .returning({ clientId: oauthAccessToken.clientId, userId: oauthAccessToken.userId })
  const removed = [...consents, ...families, ...tokens]
  return {
    members: new Set(removed.flatMap(({ userId }) => (userId ? [userId] : []))).size,
    clients: new Set(removed.map(({ clientId }) => clientId)).size,
  }
}

/**
 * Signs every current member out of one app, every install of it, in one
 * transaction. `key` is only compared in memory with the apps of the clients
 * the organization's own members use or hold, so only an app the listing shows
 * can be revoked and no other client is reachable through the key. Every
 * matching client is revoked, however many installs past the listing's cap. Revoking ends every grant members
 * gave those clients, Sim Search or not, since a grant can't be split. The
 * clients' registrations are shared beyond the organization, so they are
 * never touched, and a member can connect the app again unless the
 * organization's allowed apps refuse it.
 */
export const revokeOrganizationSearchApp = defineOrganizationConfigurationUseCase({
  operation: organizationSearchAppOperations.revoke,
  administratorError: ADMINISTRATOR_ERROR,
  async execute({ input }: { input: { organizationId: string; key: string } }) {
    const { organizationId, key } = input
    const app = await resolveAppClients(organizationId, key)
    const revoked =
      app !== null &&
      (await db.transaction((tx) =>
        revokeClientGrants(tx, app.clientIds, organizationMemberIds(organizationId))
      ))
    if (!app || !revoked || revoked.members === 0) {
      throw new OrchestrationError(
        'not_found',
        'No member of this organization has connected this app to Sim Search'
      )
    }
    return {
      key,
      label: app.label,
      revokedMembers: revoked.members,
      revokedClients: revoked.clients,
    }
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
