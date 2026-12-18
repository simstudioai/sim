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
  ORGANIZATION_SEARCH_APPS_MAX,
  type OrganizationSearchApp,
} from '@/lib/api/contracts/organization-search-apps'
import { OAUTH_SEARCH_READ_SCOPE } from '@/lib/auth/oauth-provider'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { countedSearchMcpCall } from '@/lib/knowledge/mcp/activity'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationSearchAppOperations } from '@/lib/organizations/application/operations'
import { summarizeOAuthCallbacks } from '@/lib/permission-groups/oauth-apps'

/** How far back an app's use with Sim Search counts toward the listing. */
const SEARCH_APP_ACTIVITY_DAYS = 90
const DAY_MS = 86_400_000

function activityCutoff() {
  return new Date(Date.now() - SEARCH_APP_ACTIVITY_DAYS * DAY_MS)
}

const ADMINISTRATOR_ERROR = 'Forbidden - Only organization owners and admins can manage apps'

function organizationMemberIds(organizationId: string) {
  return db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, organizationId))
}

/** An OAuth app's counted Sim Search calls in the organization within the window. */
function searchAppUseFilter(organizationId: string) {
  return and(
    eq(organizationSearchMcpInvocation.organizationId, organizationId),
    eq(organizationSearchMcpInvocation.authKind, 'oauth_access_token'),
    countedSearchMcpCall(sql`${organizationSearchMcpInvocation.outcome}`),
    gte(organizationSearchMcpInvocation.createdAt, activityCutoff())
  )
}

/** The organization's current members' use of each OAuth app with Sim Search, from the replica. */
function readSearchAppUse(organizationId: string) {
  return dbReplica
    .select({
      clientId: sql<string>`${organizationSearchMcpInvocation.oauthClientId}`,
      activeMembers: sql<number>`count(DISTINCT ${organizationSearchMcpInvocation.userId})::int`,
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
        searchAppUseFilter(organizationId),
        isNotNull(organizationSearchMcpInvocation.oauthClientId)
      )
    )
    .groupBy(organizationSearchMcpInvocation.oauthClientId)
}

/**
 * Whether {@link listOrganizationSearchApps} lists `clientId` for the
 * organization. A member's Sim Search grant is checked first, through the
 * consent index; only without one is the invocation log scanned, on the
 * replica, the same way the listing reads it.
 */
async function isSearchApp(organizationId: string, clientId: string): Promise<boolean> {
  const [granted] = await db
    .select({ id: oauthConsent.id })
    .from(oauthConsent)
    .where(
      and(
        eq(oauthConsent.clientId, clientId),
        inArray(oauthConsent.userId, organizationMemberIds(organizationId)),
        sql`${OAUTH_SEARCH_READ_SCOPE} = ANY(${oauthConsent.scopes})`
      )
    )
    .limit(1)
  if (granted) return true
  const [used] = await dbReplica
    .select({ id: organizationSearchMcpInvocation.id })
    .from(organizationSearchMcpInvocation)
    .where(
      and(
        searchAppUseFilter(organizationId),
        eq(organizationSearchMcpInvocation.oauthClientId, clientId),
        inArray(organizationSearchMcpInvocation.userId, organizationMemberIds(organizationId))
      )
    )
    .limit(1)
  return Boolean(used)
}

/**
 * Signs the members `memberIdsQuery` selects out of one OAuth client: their consent (so the next
 * sign-in asks again), their refresh families (so it can't mint another access
 * token), and their access tokens (so the ones it holds stop working). Returns
 * the members who held anything.
 */
async function revokeClientGrants(tx: DbTransaction, clientId: string, memberIdsQuery: SQLWrapper) {
  const consents = await tx
    .delete(oauthConsent)
    .where(and(eq(oauthConsent.clientId, clientId), inArray(oauthConsent.userId, memberIdsQuery)))
    .returning({ userId: oauthConsent.userId })
  const families = await tx
    .delete(oauthTokenFamily)
    .where(
      and(eq(oauthTokenFamily.clientId, clientId), inArray(oauthTokenFamily.userId, memberIdsQuery))
    )
    .returning({ userId: oauthTokenFamily.userId })
  const tokens = await tx
    .delete(oauthAccessToken)
    .where(
      and(eq(oauthAccessToken.clientId, clientId), inArray(oauthAccessToken.userId, memberIdsQuery))
    )
    .returning({ userId: oauthAccessToken.userId })
  return new Set(
    [...consents, ...families, ...tokens].flatMap(({ userId }) => (userId ? [userId] : []))
  )
}

/**
 * The OAuth apps the organization's current members used with Sim Search in
 * the last {@link SEARCH_APP_ACTIVITY_DAYS} days, or granted Sim Search and
 * still hold, most recently used first.
 *
 * Use comes from the replica, like the rest of adoption, because it scans the
 * invocation log. Grants come from the primary, so a revoke shows at once. A
 * member holds an app while they have its consent, a refresh family, or an
 * unexpired access token, which is exactly what revoking removes.
 */
export const listOrganizationSearchApps = defineOrganizationConfigurationUseCase({
  operation: organizationSearchAppOperations.list,
  administratorError: ADMINISTRATOR_ERROR,
  async execute({ input }: { input: { organizationId: string } }) {
    const members = organizationMemberIds(input.organizationId)
    const [used, consents] = await Promise.all([
      readSearchAppUse(input.organizationId),
      db
        .select({
          clientId: oauthConsent.clientId,
          userId: oauthConsent.userId,
          grantsSearch: sql<boolean>`${OAUTH_SEARCH_READ_SCOPE} = ANY(${oauthConsent.scopes})`,
        })
        .from(oauthConsent)
        .where(inArray(oauthConsent.userId, members)),
    ])

    const clientIds = [
      ...new Set([
        ...used.map((row) => row.clientId),
        ...consents.filter((row) => row.grantsSearch).map((row) => row.clientId),
      ]),
    ]
    if (clientIds.length === 0) return { apps: [], truncated: false }

    const [clients, families, tokens] = await Promise.all([
      db
        .select({
          clientId: oauthClient.clientId,
          name: oauthClient.name,
          redirectUris: oauthClient.redirectUris,
        })
        .from(oauthClient)
        .where(inArray(oauthClient.clientId, clientIds)),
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

    const holders = new Map<string, Set<string | null>>()
    for (const { clientId, userId } of [...consents, ...families, ...tokens]) {
      holders.set(clientId, (holders.get(clientId) ?? new Set()).add(userId))
    }
    const usage = new Map(used.map((row) => [row.clientId, row]))
    const apps = clients
      .map((client): OrganizationSearchApp => {
        const use = usage.get(client.clientId)
        return {
          clientId: client.clientId,
          name: client.name,
          ...summarizeOAuthCallbacks(client.redirectUris),
          activeMembers: use?.activeMembers ?? 0,
          connectedMembers: holders.get(client.clientId)?.size ?? 0,
          lastUsedAt: use?.lastUsedAt?.toISOString() ?? null,
        }
      })
      .sort(
        (left, right) =>
          compareStrings(right.lastUsedAt ?? '', left.lastUsedAt ?? '') ||
          compareStrings(left.clientId, right.clientId)
      )
    return {
      apps: apps.slice(0, ORGANIZATION_SEARCH_APPS_MAX),
      truncated: apps.length > ORGANIZATION_SEARCH_APPS_MAX,
    }
  },
})

/**
 * Signs every current member out of one OAuth app in one transaction. Only an
 * app this view lists can be revoked: one used with Sim Search in the window,
 * or one a member granted Sim Search. Revoking it ends every grant members gave
 * it, Sim Search or not, since a grant can't be split. The app's registration
 * is shared beyond the organization, so it is never touched, and a member can
 * connect it again unless the organization's allowed apps refuse it.
 */
export const revokeOrganizationSearchApp = defineOrganizationConfigurationUseCase({
  operation: organizationSearchAppOperations.revoke,
  administratorError: ADMINISTRATOR_ERROR,
  async execute({ input }: { input: { organizationId: string; clientId: string } }) {
    const { organizationId, clientId } = input
    const revoked =
      (await isSearchApp(organizationId, clientId)) &&
      (await db.transaction(async (tx) => {
        const [client] = await tx
          .select({ name: oauthClient.name })
          .from(oauthClient)
          .where(eq(oauthClient.clientId, clientId))
          .limit(1)
        if (!client) return null
        const members = await revokeClientGrants(
          tx,
          clientId,
          organizationMemberIds(organizationId)
        )
        return members.size > 0
          ? { name: client.name ?? clientId, revokedMembers: members.size }
          : null
      }))
    if (!revoked) {
      throw new OrchestrationError(
        'not_found',
        'No member of this organization has connected this app to Sim Search'
      )
    }
    return { clientId, ...revoked }
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.OAUTH_APP_REVOKED,
    resourceType: AuditResourceType.OAUTH_CLIENT,
    resourceId: result.clientId,
    resourceName: result.name,
    description: `Revoked ${result.name}'s access for ${result.revokedMembers} member${result.revokedMembers === 1 ? '' : 's'}`,
    metadata: { revokedMembers: result.revokedMembers },
  }),
})
