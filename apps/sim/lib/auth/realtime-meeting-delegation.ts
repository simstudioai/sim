import type { RealtimeOrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { FILE_DOC_INTERNAL_HEADERS } from '@sim/realtime-protocol/file-doc'
import { isMeetingDocPart } from '@sim/realtime-protocol/rooms'
import { generateId } from '@sim/utils/id'
import {
  type InternalAuthPolicy,
  InternalUnauthenticatedError,
} from '@/lib/api/server/routes/internal-json-route'
import { REALTIME_DELEGATION_MAX_TTL_MS } from '@/lib/core/application/organization-authorization'
import { HttpError } from '@/lib/core/utils/http-error'
import { findMeetingOrganizationId } from '@/lib/meetings/access'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { checkInternalApiKey } from '@/lib/mothership/request/http'

/** Answers as a meeting that is someone else's does, which is all its absence may say. */
class NoSuchMeetingDocError extends HttpError {
  readonly statusCode = 404
  constructor() {
    super('Meeting not found')
    this.name = 'NoSuchMeetingDocError'
  }
}

/**
 * Internal relay requests carry the authenticated socket's person, bounded to one document of one
 * meeting. The organization is the meeting's own; it grants nothing, since the use case checks that
 * person's membership of it and their ownership of the meeting.
 */
export const realtimeMeetingDocAuth: InternalAuthPolicy<RealtimeOrganizationDelegatedPrincipal> = {
  async authenticate(request, { meetingId, part }) {
    if (!checkInternalApiKey(request).success) throw new InternalUnauthenticatedError()
    const subjectUserId = request.headers.get(FILE_DOC_INTERNAL_HEADERS.userId)?.trim()
    const connectionId = request.headers.get(FILE_DOC_INTERNAL_HEADERS.connectionId)?.trim()
    if (!subjectUserId || !connectionId) throw new InternalUnauthenticatedError()
    if (typeof meetingId !== 'string' || !isMeetingDocPart(part)) throw new NoSuchMeetingDocError()
    const organizationId = await findMeetingOrganizationId(meetingId)
    if (!organizationId) throw new NoSuchMeetingDocError()
    const now = Date.now()
    return {
      kind: 'organization_delegated',
      serviceId: 'realtime',
      organizationId,
      subjectUserId,
      resourceScope: { meetingId, part, connectionId },
      audience: meetingOperations.readDocument.delegationAudience,
      delegationId: generateId(),
      issuedAt: new Date(now),
      expiresAt: new Date(now + REALTIME_DELEGATION_MAX_TTL_MS),
    }
  },
}
