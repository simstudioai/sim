import type { Principal } from '@sim/auth/principal'
import { isRecordLike } from '@sim/utils/object'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { UploadSessionPurpose } from '@/lib/uploads/upload-session/types'

interface SearchSourceIconSession {
  purpose: UploadSessionPurpose
  workspaceId: string | null
  userId: string
  metadata: Record<string, unknown>
}

/** The source an icon upload was started for, readable only by the session that started it. */
export function assertSearchSourceIconBinding(
  session: SearchSourceIconSession,
  principal: Principal
): { organizationId: string; sourceId: string } {
  const binding = session.metadata.searchSourceIcon
  if (
    session.purpose !== 'search_source_icon' ||
    session.workspaceId !== null ||
    !isRecordLike(binding) ||
    typeof binding.organizationId !== 'string' ||
    typeof binding.sourceId !== 'string' ||
    principal.kind !== 'session' ||
    principal.userId !== session.userId ||
    principal.sessionId !== binding.sessionId
  ) {
    throw new OrchestrationError('not_found', 'Upload session not found')
  }
  return { organizationId: binding.organizationId, sourceId: binding.sourceId }
}
