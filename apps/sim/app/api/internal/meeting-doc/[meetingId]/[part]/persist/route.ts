import { NextResponse } from 'next/server'
import { meetingDocPersistContract } from '@/lib/api/contracts/meeting-doc'
import { isOffAppHost } from '@/lib/api/mcp/host-routing'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes'
import { realtimeMeetingDocAuth } from '@/lib/auth/realtime-meeting-delegation'
import { MAX_COLLAB_DOC_PERSIST_BODY_BYTES } from '@/lib/collab-doc/state'
import { persistMeetingDoc } from '@/lib/meetings/application/documents'

const persist = defineInternalJsonRoute({
  contract: meetingDocPersistContract,
  operation: persistMeetingDoc.operation,
  auth: realtimeMeetingDocAuth,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated realtime relay; socket frame admission bounds collaborative traffic',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }, { principal }) => ({
    ...params,
    organizationId: principal.organizationId,
    docState: new Uint8Array(Buffer.from(body.docState, 'base64')),
    expectedVersion: body.expectedVersion,
  }),
  useCase: persistMeetingDoc,
  parseOptions: { maxBodyBytes: MAX_COLLAB_DOC_PERSIST_BODY_BYTES, bypassesProxy: true },
})

/** Excluded from the proxy matcher, so the route refuses the dedicated MCP host before auth itself. */
export const POST: typeof persist = (request, context) =>
  isOffAppHost(request)
    ? Promise.resolve(new NextResponse(null, { status: 404 }))
    : persist(request, context)
