import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  document,
  knowledgeBase,
  knowledgeConnector,
  knowledgeConnectorMember,
  knowledgeDocumentObservation,
  member,
  user,
} from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'
import { textArrayLiteral } from '@/lib/db/arrays'
import { EXTERNAL_GROUP_STALE_AFTER_MS } from '@/lib/knowledge/access/external-groups'
import { SOURCE_ACL_MAX_AGE_MS } from '@/lib/knowledge/access/freshness'
import { confluenceReaderGroupCondition } from '@/lib/knowledge/access/group-membership'
import type { KnowledgeAccessScope, SystemAccessScope } from '@/lib/knowledge/access/types'
import {
  connectorShowsDocuments,
  documentConnectorIsActive,
} from '@/lib/knowledge/documents/connector-lifecycle'
import { searchIntegrationAccessCondition } from '@/lib/knowledge/search/integration-policy'
import { GITHUB_INSTALLATION_PROVIDER_ID } from '@/lib/oauth/github-installation-types'
import { ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/oauth/types'

/** Every Confluence clause must match the same confirmed reader, including that reader's groups. */
function confluenceReaderClause(hasToken: (token: SQL) => SQL): SQL {
  const groups = confluenceReaderGroupCondition({
    readerSubjectToken: sql`confluence_read_grant.reader_subject_token`,
    cloudId: sql`confluence_read_grant.cloud_id`,
    organizationId: sql`${knowledgeBase.organizationId}`,
    workspaceId: sql`${knowledgeBase.workspaceId}`,
    freshEnough: sql`statement_timestamp() - (${EXTERNAL_GROUP_STALE_AFTER_MS} * interval '1 millisecond')`,
    hasToken,
  })
  return sql`(${hasToken(sql`confluence_read_grant.reader_subject_token`)} OR ${groups})`
}

/** A cached space grant cannot substitute for the reader's current Confluence site access. */
function confluenceSiteAccessCondition(scope: KnowledgeAccessScope): SQL {
  const grants = scope.kind === 'user' ? (scope.confluenceSiteGrants ?? []) : []
  const allowed =
    scope.kind !== 'user' || grants.length === 0
      ? sql`false`
      : sql`EXISTS (
    SELECT 1 FROM (VALUES ${sql.join(
      grants.map(
        (grant) => sql`(
      ${grant.connectorId}, ${grant.contentCredentialId}, ${grant.readerCredentialId}, ${grant.readerSubjectToken}, ${grant.domain}, ${grant.cloudId}
    )`
      ),
      sql`, `
    )}) AS confluence_read_grant(connector_id, content_credential_id, reader_credential_id, reader_subject_token, domain, cloud_id)
    JOIN ${knowledgeBase} ON ${knowledgeBase.id} = ${knowledgeConnector.knowledgeBaseId}
    JOIN ${credential} ON ${credential.id} = confluence_read_grant.content_credential_id
    WHERE confluence_read_grant.connector_id = ${knowledgeConnector.id}
      AND confluence_read_grant.content_credential_id = ${knowledgeConnector.credentialId}
      AND confluence_read_grant.domain = ${knowledgeConnector.sourceConfig}->>'domain'
      AND ${confluenceReaderClause((token) => sql`${token} = ANY(${document.acl})`)}
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(${document.aclRequirements}) AS confluence_required_clause(tokens)
        WHERE NOT ${confluenceReaderClause((token) => sql`confluence_required_clause.tokens ? ${token}`)}
      )
      AND ${knowledgeConnector.archivedAt} IS NULL AND ${knowledgeConnector.deletedAt} IS NULL
      AND ${knowledgeBase.deletedAt} IS NULL
      AND ${credential.type} = 'service_account'
      AND ${credential.providerId} = ${ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID}
      AND ${credential.revokedAt} IS NULL
      AND ${credential.organizationId} IS NOT DISTINCT FROM ${knowledgeBase.organizationId}
      AND ${credential.workspaceId} IS NOT DISTINCT FROM ${knowledgeBase.workspaceId}
      AND (${knowledgeBase.organizationId} IS NULL OR EXISTS (
        SELECT 1 FROM ${member} WHERE ${member.organizationId} = ${knowledgeBase.organizationId}
          AND ${member.userId} = ${scope.userId}
      ))
      AND EXISTS (
        SELECT 1 FROM ${credential}
        JOIN ${credentialGroupEnrollment} ON ${credentialGroupEnrollment.id} = ${credential.credentialGroupEnrollmentId}
        JOIN ${credentialGroup} ON ${credentialGroup.id} = ${credentialGroupEnrollment.credentialGroupId}
        JOIN ${user} ON ${user.id} = ${scope.userId}
        WHERE ${credential.id} = confluence_read_grant.reader_credential_id
          AND ${credential.type} = 'managed_oauth' AND ${credential.providerId} = 'confluence'
          AND ${credential.managedOauthStatus} = 'active' AND ${credential.revokedAt} IS NULL
          AND ('s:confluence:' || COALESCE(NULLIF(${credential.providerTenantId}, ''), '-') || ':' || ${credential.providerSubjectId}) = confluence_read_grant.reader_subject_token
          AND ${credential.organizationId} IS NOT DISTINCT FROM ${knowledgeBase.organizationId}
          AND ${credential.workspaceId} IS NOT DISTINCT FROM ${knowledgeBase.workspaceId}
          AND ${credentialGroup.organizationId} IS NOT DISTINCT FROM ${knowledgeBase.organizationId}
          AND ${credentialGroup.workspaceId} IS NOT DISTINCT FROM ${knowledgeBase.workspaceId}
          AND ${credentialGroup.status} = 'active'
          AND ${credentialGroupEnrollment.status} IN ('in_progress', 'completed')
          AND ${credentialGroupEnrollment.revokedAt} IS NULL
          AND ${user.emailVerified} = true
          AND ((${knowledgeBase.organizationId} IS NOT NULL AND ${credentialGroupEnrollment.userId} = ${scope.userId})
            OR (${knowledgeBase.workspaceId} IS NOT NULL AND ${credentialGroupEnrollment.email} = lower(btrim(${user.email}))))
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(${credentialGroup.options}) AS option
            WHERE option->>'id' = ${credential.credentialGroupOptionId} AND option->>'status' = 'active')
      )
  )`
  return sql`(${knowledgeConnector.connectorType} IS DISTINCT FROM 'confluence'
    OR ${knowledgeConnector.accessMode} <> 'admin' OR ${allowed})`
}

/** Missing credentials or missing live evidence must never downgrade an installation source. */
function githubInstallationAccessCondition(scope: KnowledgeAccessScope): SQL {
  const grants = scope.kind === 'user' ? (scope.githubInstallationGrants ?? []) : []
  const allowed =
    scope.kind !== 'user' || grants.length === 0
      ? sql`false`
      : sql`EXISTS (
    SELECT 1 FROM (VALUES ${sql.join(
      grants.map(
        (grant) => sql`(
      ${grant.connectorId}, ${grant.contentCredentialId}, ${grant.readerCredentialId}, ${grant.repositoryId}, ${grant.readerSubjectToken}
    )`
      ),
      sql`, `
    )}) AS github_read_grant(connector_id, content_credential_id, reader_credential_id, repository_id, reader_subject_token)
    JOIN ${credential} ON ${credential.id} = github_read_grant.content_credential_id
    JOIN ${knowledgeBase} ON ${knowledgeBase.id} = ${knowledgeConnector.knowledgeBaseId}
    WHERE github_read_grant.connector_id = ${knowledgeConnector.id}
      AND github_read_grant.content_credential_id = ${knowledgeConnector.credentialId}
      AND github_read_grant.repository_id = ${knowledgeConnector.sourceConfig}->>'githubRepositoryId'
      AND ${knowledgeConnector.accessMode} = 'members'
      AND ${knowledgeConnector.archivedAt} IS NULL AND ${knowledgeConnector.deletedAt} IS NULL
      AND ${knowledgeBase.deletedAt} IS NULL
      AND ${credential.type} = 'service_account'
      AND ${credential.providerId} = ${GITHUB_INSTALLATION_PROVIDER_ID}
      AND ${credential.revokedAt} IS NULL
      AND ${credential.organizationId} IS NOT DISTINCT FROM ${knowledgeBase.organizationId}
      AND ${credential.workspaceId} IS NOT DISTINCT FROM ${knowledgeBase.workspaceId}
      AND (${knowledgeBase.organizationId} IS NULL OR EXISTS (
        SELECT 1 FROM ${member} WHERE ${member.organizationId} = ${knowledgeBase.organizationId}
          AND ${member.userId} = ${scope.userId}
      ))
      AND EXISTS (
        SELECT 1 FROM ${credential}
        JOIN ${credentialGroupEnrollment} ON ${credentialGroupEnrollment.id} = ${credential.credentialGroupEnrollmentId}
        JOIN ${credentialGroup} ON ${credentialGroup.id} = ${credentialGroupEnrollment.credentialGroupId}
        JOIN ${user} ON ${user.id} = ${scope.userId}
        WHERE ${credential.id} = github_read_grant.reader_credential_id
          AND ${credential.type} = 'managed_oauth' AND ${credential.providerId} = 'github-repositories'
          AND ${credential.managedOauthStatus} = 'active' AND ${credential.revokedAt} IS NULL
          AND ('s:github-repositories:' || COALESCE(NULLIF(${credential.providerTenantId}, ''), '-') || ':' || ${credential.providerSubjectId}) = github_read_grant.reader_subject_token
          AND ${credential.organizationId} IS NOT DISTINCT FROM ${knowledgeBase.organizationId}
          AND ${credential.workspaceId} IS NOT DISTINCT FROM ${knowledgeBase.workspaceId}
          AND ${credentialGroup.organizationId} IS NOT DISTINCT FROM ${knowledgeBase.organizationId}
          AND ${credentialGroup.workspaceId} IS NOT DISTINCT FROM ${knowledgeBase.workspaceId}
          AND ${credentialGroup.status} = 'active'
          AND ${credentialGroup.id} = ${knowledgeConnector.credentialGroupId}
          AND ${credential.credentialGroupOptionId} = ${knowledgeConnector.credentialGroupOptionId}
          AND ${credentialGroupEnrollment.status} IN ('in_progress', 'completed')
          AND ${credentialGroupEnrollment.revokedAt} IS NULL
          AND ${user.emailVerified} = true
          AND ((${knowledgeBase.organizationId} IS NOT NULL AND ${credentialGroupEnrollment.userId} = ${scope.userId})
            OR (${knowledgeBase.workspaceId} IS NOT NULL AND ${credentialGroupEnrollment.email} = lower(btrim(${user.email}))))
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(${credentialGroup.options}) AS option
            WHERE option->>'id' = ${credential.credentialGroupOptionId} AND option->>'status' = 'active')
      )
  )`
  return sql`(
    ${knowledgeConnector.connectorType} IS DISTINCT FROM 'github'
    OR (NOT (${knowledgeConnector.sourceConfig}::jsonb ? 'githubRepositoryId') AND NOT EXISTS (
      SELECT 1 FROM ${credential} WHERE ${credential.id} = ${knowledgeConnector.credentialId}
        AND ${credential.providerId} = ${GITHUB_INSTALLATION_PROVIDER_ID}
    ))
    OR ${allowed}
  )`
}

/**
 * The single read-side access predicate: the document's ACL overlaps the
 * caller's token set. Small token sets use literal arrays for GIN planning;
 * large directories use one JSON parameter to avoid PostgreSQL's bind limit.
 *
 * Additional clauses preserve source intersections. Source-derived grants also
 * require recent evidence, independent of scheduler health. A drained member
 * change feed confirms unchanged observations through `memberSyncedThrough`;
 * partial listings confirm only the documents actually observed.
 */
export function knowledgeAccessCondition(scope: KnowledgeAccessScope | SystemAccessScope): SQL {
  return storedKnowledgeAccessCondition(
    scope,
    scope.kind === 'system' ? sql`true` : liveSourceAccessCondition(scope)
  )
}

/**
 * Stored access for fixed identifier/rank candidate projections only. Candidate identities
 * must pass live source authorization and knowledgeAccessCondition before content, names,
 * tags, counts, provenance, or model input are selected or returned.
 */
export function knowledgeMetadataCandidateAccessCondition(
  scope: KnowledgeAccessScope | SystemAccessScope
): SQL {
  return storedKnowledgeAccessCondition(scope, sql`true`)
}

/** Every requirement clause must reach the caller, which preserves source permission intersections. */
function aclRequirementsSatisfied(tokens: SQL): SQL {
  return sql`NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(${document.aclRequirements}) AS required_clause(tokens)
      WHERE NOT (required_clause.tokens ?| ${tokens})
    )`
}

/** The live source proofs this request carries, as the connector-scoped clause both shapes apply. */
function liveSourceAccessCondition(scope: KnowledgeAccessScope): SQL {
  return sql`(${githubInstallationAccessCondition(scope)} AND ${confluenceSiteAccessCondition(scope)})`
}

/**
 * A members-mode document is readable while one of the caller's active member identities on its
 * connector still observes it, freshly. Correlated on the document so each check is a lookup on
 * the observation primary key, which leads with `document_id`: phrased as a row-value `IN`
 * inside the access predicate's `OR`, PostgreSQL instead hashes every observation in the table
 * once per statement, a fixed cost paid by every query that carries the predicate.
 */
function memberObservationCondition(tokens: SQL, cutoff: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${knowledgeDocumentObservation}
    JOIN ${knowledgeConnectorMember}
      ON ${knowledgeConnectorMember.id} = ${knowledgeDocumentObservation.memberId}
    WHERE ${knowledgeDocumentObservation.documentId} = ${document.id}
      AND ${knowledgeConnectorMember.connectorId} = ${document.connectorId}
      AND ${knowledgeConnectorMember.status} = 'active'
      AND ${knowledgeConnectorMember.subjectToken} = ANY(${tokens})
      AND GREATEST(${knowledgeDocumentObservation.lastSeenAt}, ${knowledgeConnectorMember.memberSyncedThrough}) > ${cutoff}
  )`
}

/** Source-derived grants count only while their evidence is younger than the freshness window. */
export function sourceAclFreshnessCutoff(): SQL {
  return sql`statement_timestamp() - (${SOURCE_ACL_MAX_AGE_MS} * interval '1 millisecond')`
}

/** A document readable by the whole workspace: the ACL is exactly the workspace token. */
function documentHasWorkspaceAcl(): SQL {
  return sql`${document.acl} = ARRAY['ws']::text[]`
}

/**
 * A document whose readability every predicate here decides from its knowledge base and
 * connector alone: its ACL is exactly the workspace token and it has no requirement clauses.
 * The columns that differ between such documents (`acl_verified_at`, the document's own
 * observations) are read only behind `documentHasMirroredAcl`, which it never passes. Counts
 * rely on this to check one document per connector; a clause that reads another per-document
 * column for these documents must narrow this condition, and the partial index in
 * `packages/db/schema.ts` that mirrors it.
 */
export function documentAccessFollowsConnector(): SQL {
  return sql`(${documentHasWorkspaceAcl()} AND ${document.aclRequirements} = '[]'::jsonb)`
}

/** A document carrying mirrored source permissions rather than the workspace token. */
function documentHasMirroredAcl(): SQL {
  return sql`${document.acl} <> ARRAY['ws']::text[]`
}

/** Keep {@link documentAccessFollowsConnector} true of every clause added here. */
function storedKnowledgeAccessCondition(
  scope: KnowledgeAccessScope | SystemAccessScope,
  liveSourceAccess: SQL
): SQL {
  if (scope.kind === 'system') return documentConnectorIsActive()
  if (scope.tokens.length === 0) return sql`false`
  const tokens = textArrayLiteral(scope.tokens)
  const cutoff = sourceAclFreshnessCutoff()
  return sql`(
    ${aclOverlap(tokens)}
    AND ${aclRequirementsSatisfied(tokens)}
    AND (
      (${document.connectorId} IS NULL AND ${documentHasWorkspaceAcl()})
      OR EXISTS (
        SELECT 1 FROM ${knowledgeConnector}
        WHERE ${knowledgeConnector.id} = ${document.connectorId}
          AND ${connectorShowsDocuments()}
          AND ${knowledgeConnector.accessRewritePending} = false
          AND ${searchIntegrationAccessCondition()}
          AND ${liveSourceAccess}
          AND (
            (${knowledgeConnector.accessMode} = 'workspace' AND ${documentHasWorkspaceAcl()})
            OR (${documentHasMirroredAcl()} AND (
            (${knowledgeConnector.accessMode} = 'admin' AND ${document.aclVerifiedAt} > ${cutoff})
            OR (${knowledgeConnector.accessMode} = 'members' AND ${memberObservationCondition(tokens, cutoff)})
            ))
          )
      )
    )
  )`
}

/**
 * The token half of the stored access predicate: one spelling of the overlap, so the indexed
 * search probe's reach and the full predicate cannot drift.
 */
function aclOverlap(tokens: SQL): SQL {
  return sql`${document.acl} && ${tokens}`
}
