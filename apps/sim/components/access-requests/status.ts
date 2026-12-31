import { isApprovedWithChange } from '@/lib/access-requests/requested-for'
import type { AccessRequestRecord, AccessRequestStatus } from '@/lib/api/contracts/access-requests'

export const ACCESS_REQUEST_STATUS_LABELS = {
  pending: 'Pending',
  fulfilled: 'Fulfilled',
  declined: 'Declined',
  cancelled: 'Cancelled',
  closed: 'Closed',
} as const satisfies Record<AccessRequestStatus, string>

/** A request's status as its requester reads it, saying when approval gave something else. */
export function accessRequestStatusLabel(
  request: Pick<AccessRequestRecord, 'status' | 'requestedFor' | 'grantedFor'>
): string {
  return isApprovedWithChange(request)
    ? 'Approved with a change'
    : ACCESS_REQUEST_STATUS_LABELS[request.status]
}
