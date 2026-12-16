import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { ssoDomain, ssoProvider } from '@sim/db/schema'
import { ssoProviderDomainKey } from '@sim/db/sso-primary-provider'
import { isTruthyEnv } from '@sim/utils/coerce'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { normalizeSSODomain } from '@sim/utils/sso-domain'
import { and, asc, eq, sql } from 'drizzle-orm'
import {
  type CursorKey,
  keysetColumns,
  keysetPage,
  type ListSortOrder,
  listOrderBy,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { invalidateSsoPolicyCache } from '@/lib/auth/sso-policy'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationSecurityOperations } from '@/lib/organizations/application/operations'
import {
  addOrganizationDomainBodySchema,
  MAX_ORGANIZATION_DOMAINS,
} from '@/lib/organizations/domain-validation'
import {
  buildChallengeHost,
  checkDomainTxtRecord,
  generateVerificationToken,
} from '@/ee/sso/lib/domain-verification'

type DomainRow = typeof ssoDomain.$inferSelect
export type DomainSettingsValue = Omit<DomainRow, 'verificationToken'> & {
  verificationToken: string | null
}
interface OrganizationInput {
  organizationId: string
}
interface DomainInput extends OrganizationInput {
  domainId: string
}

function domainValue(
  row: DomainRow,
  principal: Principal,
  includeToken: boolean
): DomainSettingsValue {
  return {
    ...row,
    verificationToken:
      (principal.kind === 'session' ||
        principal.kind === 'personal_api_key' ||
        principal.kind === 'oauth_access_token') &&
      includeToken &&
      row.status === 'pending'
        ? row.verificationToken
        : null,
  }
}
async function requireDomainEnterprise(organizationId: string) {
  /** Without billing every team is entitled; a personal organization never is. */
  if (!(await isOrganizationOnEnterprisePlan(organizationId)))
    throw new ForbiddenOperationError(
      'ENTERPRISE_PLAN_REQUIRED',
      'Domain verification is available on Enterprise plans only'
    )
}
function domainConflict(): never {
  throw new OrchestrationError(
    'conflict',
    'This domain is already verified by another organization'
  )
}
function requiresDomainDnsVerification(): boolean {
  return isHosted || !isTruthyEnv(env.SSO_SKIP_DOMAIN_VERIFICATION)
}
function providersOnDomain(organizationId: string, domain: string) {
  return and(
    eq(ssoProvider.organizationId, organizationId),
    sql`${ssoProviderDomainKey} = ${domain}`
  )
}

async function lockAndAuthorizeDomainMutation(
  tx: DbTransaction,
  principal: Principal,
  operation: OrganizationOperation,
  organizationId: string
) {
  await acquireOrganizationMutationLock(tx, organizationId)
  return authorizeOrganizationOperation(
    principal,
    operation,
    { organizationId },
    { executor: tx, forUpdate: true }
  )
}
export class DomainVerificationLookupError extends OrchestrationError {
  constructor(
    readonly status: 422 | 503,
    message: string
  ) {
    super('validation', message)
  }
}

export const listOrganizationDomains = defineOrganizationConfigurationUseCase({
  operation: organizationSecurityOperations.listDomains,
  async execute({
    principal,
    input,
    context,
  }: {
    principal: Principal
    input: OrganizationInput & {
      limit?: number
      sortBy?: 'domain'
      sortOrder?: ListSortOrder
      cursorKeys?: CursorKey[]
    }
    context: { role: string }
  }) {
    const isEnterprise = await isOrganizationOnEnterprisePlan(input.organizationId)
    if (!isEnterprise)
      return { isEnterprise: false, domains: [], truncated: false, nextCursorKeys: null }
    if (input.limit !== undefined && principal.kind !== 'organization_delegated') {
      const sortKeys = [
        textKey(ssoDomain.domain, (row: DomainRow) => row.domain),
        textKey(ssoDomain.id, (row: DomainRow) => row.id),
      ]
      const rows = await db
        .select()
        .from(ssoDomain)
        .where(
          and(
            eq(ssoDomain.organizationId, input.organizationId),
            resumeKeyset(sortKeys, input.cursorKeys, input.sortOrder ?? 'asc')
          )
        )
        .orderBy(...listOrderBy(keysetColumns(sortKeys), input.sortOrder ?? 'asc'))
        .limit(input.limit + 1)
      const page = keysetPage(sortKeys, rows, input.limit)
      return {
        isEnterprise: true,
        truncated: false,
        nextCursorKeys: page.nextCursorKeys,
        domains: page.data.map((row) =>
          domainValue(row, principal, context.role === 'owner' || context.role === 'admin')
        ),
      }
    }
    const query = db
      .select()
      .from(ssoDomain)
      .where(eq(ssoDomain.organizationId, input.organizationId))
      .orderBy(asc(ssoDomain.createdAt))
    const rows =
      principal.kind === 'organization_delegated'
        ? await query.limit(MAX_ORGANIZATION_DOMAINS + 1)
        : await query
    const truncated =
      principal.kind === 'organization_delegated' && rows.length > MAX_ORGANIZATION_DOMAINS
    return {
      isEnterprise: true,
      truncated,
      nextCursorKeys: null,
      domains: (truncated ? rows.slice(0, MAX_ORGANIZATION_DOMAINS) : rows).map((row) =>
        domainValue(row, principal, context.role === 'owner' || context.role === 'admin')
      ),
    }
  },
})

export const addOrganizationDomain = defineOrganizationConfigurationUseCase({
  operation: organizationSecurityOperations.addDomain,
  administratorError: 'Forbidden - Only organization owners and admins can manage domains',
  async execute({
    principal,
    input,
    context,
  }: {
    principal: Principal
    input: OrganizationInput & { domain: string }
    context: { userId: string }
  }) {
    await requireDomainEnterprise(input.organizationId)
    const domain = normalizeSSODomain(addOrganizationDomainBodySchema.parse(input).domain)
    if (!domain)
      throw new OrchestrationError('validation', 'Enter a valid domain, for example acme.com')
    const [verifiedElsewhere] = await db
      .select({ organizationId: ssoDomain.organizationId })
      .from(ssoDomain)
      .where(and(eq(ssoDomain.domain, domain), eq(ssoDomain.status, 'verified')))
      .limit(1)
    if (verifiedElsewhere && verifiedElsewhere.organizationId !== input.organizationId)
      domainConflict()
    try {
      return await db.transaction(async (tx) => {
        await lockAndAuthorizeDomainMutation(
          tx,
          principal,
          organizationSecurityOperations.addDomain,
          input.organizationId
        )
        const [existing] = await tx
          .select()
          .from(ssoDomain)
          .where(
            and(eq(ssoDomain.organizationId, input.organizationId), eq(ssoDomain.domain, domain))
          )
          .limit(1)
        if (existing) return { domain: domainValue(existing, principal, true), created: false }
        const rows = await tx
          .select({ id: ssoDomain.id })
          .from(ssoDomain)
          .where(eq(ssoDomain.organizationId, input.organizationId))
          .limit(MAX_ORGANIZATION_DOMAINS)
        if (rows.length >= MAX_ORGANIZATION_DOMAINS)
          throw new OrchestrationError(
            'validation',
            `An organization can claim at most ${MAX_ORGANIZATION_DOMAINS} domains`
          )
        const [created] = await tx
          .insert(ssoDomain)
          .values({
            id: generateId(),
            organizationId: input.organizationId,
            domain,
            status: 'pending',
            verificationToken: generateVerificationToken(),
            createdBy: context.userId,
          })
          .returning()
        if (!created) throw new Error('Domain insert returned no row')
        return { domain: domainValue(created, principal, true), created: true }
      })
    } catch (error) {
      if (getPostgresErrorCode(error) === '23505') {
        const [winner] = await db
          .select()
          .from(ssoDomain)
          .where(
            and(eq(ssoDomain.organizationId, input.organizationId), eq(ssoDomain.domain, domain))
          )
          .limit(1)
        if (winner) return { domain: domainValue(winner, principal, true), created: false }
      }
      throw error
    }
  },
  projectAudit: ({ input, result }) =>
    result.created
      ? {
          action: AuditAction.ORGANIZATION_DOMAIN_ADDED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: input.organizationId,
          description: `Claimed domain ${result.domain.domain} for verification`,
          metadata: { domain: result.domain.domain },
        }
      : undefined,
})

export const removeOrganizationDomain = defineOrganizationConfigurationUseCase({
  operation: organizationSecurityOperations.removeDomain,
  administratorError: 'Forbidden - Only organization owners and admins can remove domains',
  async execute({ principal, input }: { principal: Principal; input: DomainInput }) {
    await requireDomainEnterprise(input.organizationId)
    const removed = await db.transaction(async (tx) => {
      await lockAndAuthorizeDomainMutation(
        tx,
        principal,
        organizationSecurityOperations.removeDomain,
        input.organizationId
      )
      const [deleted] = await tx
        .delete(ssoDomain)
        .where(
          and(eq(ssoDomain.id, input.domainId), eq(ssoDomain.organizationId, input.organizationId))
        )
        .returning({ domain: ssoDomain.domain })
      if (!deleted) return null
      await tx
        .update(ssoProvider)
        .set({ domainVerified: false })
        .where(providersOnDomain(input.organizationId, deleted.domain))
      return deleted
    })
    if (!removed) throw new OrchestrationError('not_found', 'Domain not found')
    invalidateSsoPolicyCache(input.organizationId)
    return removed
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_DOMAIN_REMOVED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: `Removed domain ${result.domain}`,
    metadata: { domain: result.domain },
  }),
})

export const verifyOrganizationDomain = defineOrganizationConfigurationUseCase({
  operation: organizationSecurityOperations.verifyDomain,
  administratorError: 'Forbidden - Only organization owners and admins can verify domains',
  async execute({ principal, input }: { principal: Principal; input: DomainInput }) {
    await requireDomainEnterprise(input.organizationId)
    const [row] = await db
      .select()
      .from(ssoDomain)
      .where(
        and(eq(ssoDomain.id, input.domainId), eq(ssoDomain.organizationId, input.organizationId))
      )
      .limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Domain not found')
    if (row.status === 'verified')
      return { domain: domainValue(row, principal, true), verified: false }
    if (requiresDomainDnsVerification()) {
      const lookup = await checkDomainTxtRecord(row.domain, row.verificationToken)
      if (lookup === 'unavailable')
        throw new DomainVerificationLookupError(
          503,
          "We couldn't complete the DNS lookup, so we can't tell yet whether your record is published. Try again in a few minutes — if it keeps failing, check that your domain's nameservers are responding."
        )
      if (lookup === 'absent')
        throw new DomainVerificationLookupError(
          422,
          'The verification TXT record was not found yet. DNS changes can take up to 48 hours to propagate — add the record shown and try again.'
        )
    }
    const [verifiedElsewhere] = await db
      .select({ organizationId: ssoDomain.organizationId })
      .from(ssoDomain)
      .where(and(eq(ssoDomain.domain, row.domain), eq(ssoDomain.status, 'verified')))
      .limit(1)
    if (verifiedElsewhere && verifiedElsewhere.organizationId !== input.organizationId)
      domainConflict()
    let result: { domain: DomainSettingsValue; verified: boolean }
    try {
      result = await db.transaction(async (tx) => {
        await lockAndAuthorizeDomainMutation(
          tx,
          principal,
          organizationSecurityOperations.verifyDomain,
          input.organizationId
        )
        const flipped = await tx
          .update(ssoDomain)
          .set({ status: 'verified', verifiedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(ssoDomain.id, input.domainId),
              eq(ssoDomain.organizationId, input.organizationId),
              eq(ssoDomain.verificationToken, row.verificationToken),
              eq(ssoDomain.status, 'pending')
            )
          )
          .returning()
        const current =
          flipped[0] ??
          (
            await tx
              .select()
              .from(ssoDomain)
              .where(
                and(
                  eq(ssoDomain.id, input.domainId),
                  eq(ssoDomain.organizationId, input.organizationId)
                )
              )
              .limit(1)
          )[0]
        if (current?.status !== 'verified')
          throw new OrchestrationError(
            'conflict',
            'The domain changed during verification. Refresh and try again.'
          )
        await tx
          .update(ssoProvider)
          .set({ domainVerified: true })
          .where(providersOnDomain(input.organizationId, current.domain))
        return { domain: domainValue(current, principal, true), verified: flipped.length > 0 }
      })
    } catch (error) {
      if (getPostgresErrorCode(error) === '23505') domainConflict()
      throw error
    }
    invalidateSsoPolicyCache(input.organizationId)
    return result
  },
  projectAudit: ({ input, result }) =>
    result.verified
      ? {
          action: AuditAction.ORGANIZATION_DOMAIN_VERIFIED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: input.organizationId,
          description: `Verified domain ${result.domain.domain}`,
          metadata: {
            domain: result.domain.domain,
            verificationMethod: requiresDomainDnsVerification() ? 'dns' : 'operator',
          },
        }
      : undefined,
})

/** Verification tokens never enter the model, including for administrator delegates. */
export function projectOrganizationDomainForTool(row: DomainSettingsValue) {
  return {
    id: row.id,
    domain: row.domain,
    status: row.status,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    challengeHost: buildChallengeHost(row.domain),
  }
}
