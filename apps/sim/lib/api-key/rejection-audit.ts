import { AuditAction, AuditResourceType, recordAccessDenied } from '@sim/audit'
import { createLogger, getRequestContext } from '@sim/logger'
import { getMemberOrganizationId } from '@/lib/auth/security-policy'

const logger = createLogger('ApiKeyRejectionAudit')

export type ApiKeyRejectionReason =
  'expired' | 'owner_suspended' | 'owner_banned' | 'missing_api_scope'

/** A key that exists and was refused, with whichever tenant its row names. */
interface RejectedApiKey {
  id: string
  name: string
  /** The owner of a personal key; not set for a shared key, whose creator is a bystander. */
  ownerId?: string
  workspaceId?: string | null
  organizationId?: string
}

/**
 * Records that a real key was refused. The key's owner is named as its owner and not as the actor,
 * since whoever still holds an ended key may be someone else. An unknown key belongs to no tenant,
 * so there is nothing to record. Never throws, and settles after the caller is answered.
 */
export function recordApiKeyRejection(key: RejectedApiKey, reason: ApiKeyRejectionReason): void {
  void writeRejection(key, reason).catch((error) => {
    logger.error('Failed to record a rejected API key', { error, keyId: key.id })
  })
}

async function writeRejection(key: RejectedApiKey, reason: ApiKeyRejectionReason): Promise<void> {
  const organizationId = key.workspaceId
    ? null
    : (key.organizationId ?? (await getMemberOrganizationId(key.ownerId)))
  if (!key.workspaceId && !organizationId) return
  const headers = getRequestContext()?.headers
  recordAccessDenied({
    key: `${key.id}:${reason}`,
    params: {
      workspaceId: key.workspaceId,
      actorId: null,
      action: AuditAction.API_KEY_REJECTED,
      resourceType: AuditResourceType.API_KEY,
      resourceId: key.id,
      resourceName: key.name,
      description: `Rejected API key: ${key.name}`,
      metadata: {
        ...(organizationId ? { organizationId } : {}),
        reason,
        ...(key.ownerId ? { ownerId: key.ownerId } : {}),
      },
      ...(headers ? { request: { headers } } : {}),
    },
  })
}
