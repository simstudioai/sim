import type { RealtimeOrganizationDelegatedPrincipal } from '@sim/auth/principal'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { generateId } from '@sim/utils/id'
import * as Y from 'yjs'
import { applyMarkdownToYDoc } from '@/lib/collab-doc/converter'
import {
  buildMeetingDocSeed,
  getMeetingDocAccess,
  persistMeetingDoc,
} from '@/lib/meetings/application/documents'

/** The relay acting for one person's socket, on one document of one meeting. */
export function relayFor(
  userId: string,
  organizationId: string,
  meetingId: string,
  part: MeetingDocPart
): RealtimeOrganizationDelegatedPrincipal {
  return {
    kind: 'organization_delegated',
    serviceId: 'realtime',
    organizationId,
    subjectUserId: userId,
    resourceScope: { meetingId, part, connectionId: 'socket-1' },
    audience: 'sim:meeting-documents',
    delegationId: generateId(),
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 30_000),
  }
}

/** One person's editor on one document, as the relay drives it. */
export function editorOf(
  person: { userId: string; organizationId: string },
  meetingId: string,
  part: MeetingDocPart
) {
  const call = () => ({
    principal: relayFor(person.userId, person.organizationId, meetingId, part),
    input: { organizationId: person.organizationId, meetingId, part },
  })
  return {
    access: () => getMeetingDocAccess.execute(call()),
    seed: () => buildMeetingDocSeed.execute(call()),
    persist(docState: Uint8Array, expectedVersion?: number) {
      const { principal, input } = call()
      return persistMeetingDoc.execute({
        principal,
        input: { ...input, docState, expectedVersion },
      })
    },
    /** Opens the document, rewrites it to say `markdown`, and leaves saving it to the test. */
    async rewrite(markdown: string) {
      const { update, version } = await this.seed()
      const doc = new Y.Doc()
      Y.applyUpdate(doc, update)
      applyMarkdownToYDoc(doc, markdown)
      return { state: Y.encodeStateAsUpdate(doc), version }
    },
    /** Opens the document, rewrites it to say `markdown`, and saves it. */
    async save(markdown: string) {
      const { state, version } = await this.rewrite(markdown)
      return this.persist(state, version)
    },
  }
}
