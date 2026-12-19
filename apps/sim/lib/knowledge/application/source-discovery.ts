import type { Principal } from '@sim/auth/principal'
import { generateId } from '@sim/utils/id'
import { isPlainRecord } from '@sim/utils/object'
import { decryptApiKey } from '@/lib/api-key/crypto'
import type {
  SourceDiscoveryInput,
  SourceDiscoveryStatus,
} from '@/lib/api/contracts/knowledge/source-discovery'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import {
  assertConnectorTypeAllowed,
  resolveConnectorApiKey,
} from '@/lib/knowledge/application/connectors'
import { requireSearchSource } from '@/lib/knowledge/application/manage-search-sources'
import { searchSourceOperations } from '@/lib/knowledge/application/operations'
import {
  credentialBinding,
  requireCompleteImport,
} from '@/lib/knowledge/application/source-permission-imports'
import { readPermissionSource } from '@/lib/knowledge/application/source-permissions'
import { startGroupDiscovery } from '@/lib/knowledge/connectors/group-discovery'
import { loadPermissionImport } from '@/lib/knowledge/connectors/permission-import-store'
import { readConnectorPermissionMetadata } from '@/lib/knowledge/connectors/permission-store'
import { getKnowledgeConnector } from '@/lib/knowledge/orchestration/connectors'
import { requireOrganizationSearchApproval } from '@/lib/knowledge/search/integration-policy'
import {
  discoveryOwner,
  discoveryReference,
  type DiscoveryState,
  getDiscovery,
  requireSameGitLabHost,
} from '@/connectors/gitlab/permission-config/discovery'

type StartInput = SourceDiscoveryInput & { organizationId: string }

function progress(discoveryId: string, state: DiscoveryState): SourceDiscoveryStatus {
  return {
    discoveryId,
    status: state.status,
    projects: state.cursor.count,
    total: state.cursor.total,
    error: state.error,
  }
}

function checkRevision(revision: number, expected?: number) {
  if (revision !== expected)
    throw new OrchestrationError(
      'conflict',
      'Permissions changed. Read the current revision and start again.'
    )
}

async function groupRequest(principal: Principal, input: StartInput) {
  const { setup, organizationId, sourceId, expectedRevision, importId } = input
  if (setup) {
    if (importId || (!sourceId && expectedRevision !== undefined))
      throw new OrchestrationError(
        'validation',
        'Use a revision only when editing an existing source. Omit the import ID for setup.'
      )
    const config = { ...setup.sourceConfig, scope: 'group' }
    const suppliedToken = await resolveConnectorApiKey(setup.apiKey, principal, undefined)
    let token = suppliedToken
    let existing
    if (sourceId) {
      const context = await requireSearchSource(principal, { organizationId, sourceId })
      const source = await getKnowledgeConnector(context.knowledgeBaseId, sourceId)
      if (source?.connectorType !== 'gitlab' || source.accessMode !== 'admin')
        throw new OrchestrationError('not_found', 'GitLab source not found.')
      const [snapshot] = await readConnectorPermissionMetadata([sourceId], ['mode'])
      const revision = snapshot?.revision ?? 0
      checkRevision(revision, expectedRevision)
      existing = { knowledgeBaseId: context.knowledgeBaseId, sourceId, revision }
      if (!token && source.encryptedApiKey) {
        requireSameGitLabHost(source.sourceConfig, config.host)
        token = (await decryptApiKey(source.encryptedApiKey)).decrypted
      }
    }
    if (!token)
      throw new OrchestrationError('validation', 'Provide a GitLab token to discover projects.')
    return { config, token, mode: setup.mode, source: existing, useSavedToken: !suppliedToken }
  }
  if (!sourceId || expectedRevision === undefined)
    throw new OrchestrationError(
      'validation',
      'Provide a source ID and the permission revision read before export.'
    )
  const source = await readPermissionSource({ sourceId, organizationId }, false)
  checkRevision(source.revision, expectedRevision)
  if (importId) {
    const record = await loadPermissionImport(importId, sourceId)
    if (!record || record.credentialBinding !== credentialBinding(principal))
      throw new OrchestrationError('not_found', 'Permission import not found.')
    if (record.completedRevision !== null || record.expiresAt <= new Date())
      throw new OrchestrationError('conflict', 'This import has expired or is already complete.')
    checkRevision(record.expectedRevision, expectedRevision)
    requireCompleteImport(record)
  }
  if (
    source.connectorType !== 'gitlab' ||
    !isPlainRecord(source.sourceConfig) ||
    !source.encryptedApiKey
  )
    throw new OrchestrationError('validation', 'An admin must update this GitLab connection.')
  if (source.sourceConfig.scope !== 'group') return null
  return {
    config: source.sourceConfig,
    source: { knowledgeBaseId: source.knowledgeBaseId, sourceId, revision: source.revision },
    useSavedToken: true,
    token: (await decryptApiKey(source.encryptedApiKey)).decrypted,
    mode: 'csv' as const,
  }
}

/** Authorize the canonical source before placing its encrypted configuration in temporary storage. */
export const startSourceDiscovery = defineAuthorizedOrganizationUseCase({
  operation: searchSourceOperations.startDiscovery,
  async execute({
    principal,
    input,
    context,
  }: OrganizationUseCaseContext<StartInput>): Promise<SourceDiscoveryStatus> {
    const { organizationId, userId } = context
    await requireOrganizationSearchAvailable(organizationId)
    await requireOrganizationSearchApproval(organizationId, 'gitlab')
    if (!input.sourceId)
      await assertConnectorTypeAllowed(
        principal,
        { kind: 'organization', organizationId },
        'gitlab'
      )
    const request = await groupRequest(principal, input)
    if (!request) return { status: 'ready', projects: 0 }
    const discoveryId = generateId()
    const reference = discoveryReference(
      principal,
      { ...input, discoveryId },
      input.setup ? 'setup' : 'permissions'
    )
    if (!reference) throw new OrchestrationError('internal', 'Could not start discovery.')
    const state = await startGroupDiscovery(reference, organizationId, userId, request)
    return progress(discoveryId, state)
  },
})

/** Progress is credential-bound and contains only counts and safe validation messages. */
export const readSourceDiscovery = defineAuthorizedOrganizationUseCase({
  operation: searchSourceOperations.readDiscovery,
  async execute({
    principal,
    input,
    context,
  }: OrganizationUseCaseContext<{ organizationId: string; discoveryId: string }>) {
    const state = await getDiscovery(
      input.discoveryId,
      discoveryOwner(principal, context.organizationId)
    )
    return progress(input.discoveryId, state)
  },
})
