import { cn } from '@sim/emcn'
import type { JoinFileDocError } from '@sim/realtime-protocol/file-doc'
import type { CollaborationStatus } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/readiness'

interface CollaborationNoticeProps {
  status: CollaborationStatus
  failure: JoinFileDocError | null
  /** Set where writing goes on without the connection. */
  keepsChanges?: boolean
  className?: string
}

/** Says when a shared document is out of reach, and whether it will come back by itself. */
export function CollaborationNotice({
  status,
  failure,
  keepsChanges = false,
  className,
}: CollaborationNoticeProps) {
  const isFatal = status === 'fatal' && failure
  if (status !== 'reconnecting' && !isFatal) return null
  return (
    <div
      role='status'
      aria-live='polite'
      className={cn(
        'border-b border-[var(--border)] px-4 py-2 text-small text-[var(--text-muted)]',
        className
      )}
    >
      {!isFatal
        ? keepsChanges
          ? 'Reconnecting. Your changes are kept and will be saved.'
          : 'Reconnecting...'
        : failure.code === 'ACCESS_REVOKED' || failure.code === 'ACCESS_DENIED'
          ? 'You no longer have edit access to this document.'
          : 'Live editing is unavailable.'}
    </div>
  )
}
