import { db } from '@sim/db'
import { credential, credentialGroup, credentialGroupEnrollment } from '@sim/db/schema'
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm'
import { LIVE_ENROLLMENT_STATUSES } from '@/lib/credential-groups/credentials'

/** Beyond one person's accounts, every further row is another person's claim: already a conflict. */
const LINKED_IDENTITY_SCAN_LIMIT = 50

/** Slack accounts in one Slack workspace that people connected to the organization and still share. */
export function findLinkedSlackAccounts(
  organizationId: string,
  teamId: string,
  match: SQL | undefined
) {
  /** An absent filter would be dropped from the query and match everyone's account. */
  if (!match) throw new Error('Finding a linked Slack account needs a person to match')
  return db
    .select({ subjectId: credential.providerSubjectId, userId: credentialGroupEnrollment.userId })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credential.credentialGroupEnrollmentId, credentialGroupEnrollment.id)
    )
    .innerJoin(credentialGroup, eq(credentialGroupEnrollment.credentialGroupId, credentialGroup.id))
    .where(
      and(
        eq(credential.organizationId, organizationId),
        eq(credentialGroup.organizationId, organizationId),
        eq(credentialGroup.status, 'active'),
        inArray(credentialGroupEnrollment.status, [...LIVE_ENROLLMENT_STATUSES]),
        eq(credential.type, 'managed_oauth'),
        eq(credential.providerId, 'slack'),
        eq(credential.managedOauthStatus, 'active'),
        sql`EXISTS (
          SELECT 1 FROM jsonb_array_elements(${credentialGroup.options}) AS option
          WHERE option->>'id' = ${credential.credentialGroupOptionId}
            AND option->>'status' = 'active'
        )`,
        eq(credential.providerTenantId, teamId),
        match
      )
    )
    .limit(LINKED_IDENTITY_SCAN_LIMIT)
}
