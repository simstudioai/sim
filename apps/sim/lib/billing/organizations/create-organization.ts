import { db } from '@sim/db'
import { member, organization } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, ne } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'
import {
  ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE,
  getUserTeamMembership,
} from '@/lib/organizations/membership-read'
import {
  convertPersonalOrganizationToTeamTx,
  lockPersonalOrganizationForConversionTx,
} from '@/lib/organizations/personal'

const ORGANIZATION_SLUG_REGEX = /^[a-z0-9-_]+$/

export class OrganizationSlugInvalidError extends OrchestrationError {
  constructor() {
    super(
      'validation',
      'Organization slug can only contain lowercase letters, numbers, hyphens, and underscores.'
    )
  }
}

/**
 * The would-be owner already belongs to a team, typically one they joined while this creation
 * waited for their billing identity. A person holds one membership, so the team they joined stands
 * and this creation is refused.
 */
export class OrganizationOwnerAlreadyInTeamError extends OrchestrationError {
  constructor(
    readonly userId: string,
    readonly organizationId: string
  ) {
    super('conflict', ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE)
  }
}

export class OrganizationSlugTakenError extends OrchestrationError {
  constructor() {
    super('validation', 'This slug is already taken')
  }
}

interface CreateOrganizationWithOwnerParams {
  ownerUserId: string
  name: string
  /** The slug, or how to build it from the organization's id (which a conversion keeps). */
  slug: string | ((organizationId: string) => string)
  metadata?: Record<string, unknown>
  /** Who is starting the team, recorded when it converts the owner's personal organization. */
  actor: PersonalOrganizationAuditActor
}

interface EnsureOrganizationSlugAvailableParams {
  slug: string
  excludeOrganizationId?: string
}

interface CreateOrganizationWithOwnerResult {
  organizationId: string
  memberId: string
}

export function validateOrganizationSlugOrThrow(slug: string): void {
  if (!ORGANIZATION_SLUG_REGEX.test(slug)) {
    throw new OrganizationSlugInvalidError()
  }
}

export async function ensureOrganizationSlugAvailable({
  slug,
  excludeOrganizationId,
}: EnsureOrganizationSlugAvailableParams): Promise<void> {
  const whereClause = excludeOrganizationId
    ? and(eq(organization.slug, slug), ne(organization.id, excludeOrganizationId))
    : eq(organization.slug, slug)

  const existingOrganization = await db
    .select({ id: organization.id })
    .from(organization)
    .where(whereClause)
    .limit(1)

  if (existingOrganization.length > 0) {
    throw new OrganizationSlugTakenError()
  }
}

export async function createOrganizationWithOwner(
  params: CreateOrganizationWithOwnerParams
): Promise<CreateOrganizationWithOwnerResult> {
  return db.transaction((tx) => createOrganizationWithOwnerTx(tx, params))
}

/**
 * Transaction-enlisted team organization creation. An owner who has a personal organization
 * starts the team from it: it becomes the team in place, keeping its id and organization-level
 * content, and its workspaces return to the organization-less personal state for the caller's
 * usual attach, exactly as an owner's personal workspaces were before personal organizations.
 *
 * `organization.slug` has no unique constraint, so the slug check here is only
 * as strong as the transaction it runs in. A caller that needs the check and
 * the insert to be atomic against other processes — provisioning a
 * well-known slug from several replicas, for instance — must hold its own
 * advisory lock for the life of the transaction it passes in. Splitting the
 * check and the insert across two transactions allows duplicate slugs.
 */
export async function createOrganizationWithOwnerTx(
  tx: DbTransaction,
  { ownerUserId, name, slug: slugFor, metadata = {}, actor }: CreateOrganizationWithOwnerParams
): Promise<CreateOrganizationWithOwnerResult> {
  const personalOrganizationId = await lockPersonalOrganizationForConversionTx(tx, ownerUserId)
  const organizationId = personalOrganizationId ?? `org_${generateId()}`
  const slug = typeof slugFor === 'string' ? slugFor : slugFor(organizationId)
  validateOrganizationSlugOrThrow(slug)

  const teamMembership = await getUserTeamMembership(ownerUserId, tx)
  if (teamMembership) {
    throw new OrganizationOwnerAlreadyInTeamError(ownerUserId, teamMembership.organizationId)
  }
  const existingOrganization = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.slug, slug))
    .limit(1)

  if (existingOrganization.length > 0) {
    throw new OrganizationSlugTakenError()
  }

  const converted = await convertPersonalOrganizationToTeamTx(tx, {
    userId: ownerUserId,
    name,
    slug,
    metadata,
    actor,
  })
  if (converted) {
    return { organizationId: converted.organizationId, memberId: converted.memberId }
  }

  const memberId = generateId()
  const now = new Date()
  await tx.insert(organization).values({
    id: organizationId,
    name,
    slug,
    metadata,
    createdAt: now,
    updatedAt: now,
  })
  await tx.insert(member).values({
    id: memberId,
    userId: ownerUserId,
    organizationId,
    role: 'owner',
    createdAt: now,
  })

  return { organizationId, memberId }
}
