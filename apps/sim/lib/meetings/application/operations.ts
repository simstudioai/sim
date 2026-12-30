import { defineOperation } from '@/lib/core/application/operation'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

/** Meetings are no part of Sim Search, so a Search-only member reaches none of these. */
const member = { minimumRole: 'member', requiresSeat: true, principalKinds: ['session'] } as const
/** Ending a recording stays open to someone who became Search-only while it ran. */
const recorder = { minimumRole: 'member', principalKinds: ['session'] } as const
/** Only the realtime relay, for the person whose socket it is. No request of theirs reaches these. */
const relay = {
  minimumRole: 'member',
  requiresSeat: true,
  principalKinds: ['organization_delegated'],
  delegationAudience: 'sim:meeting-documents',
  delegatedServices: ['realtime'],
} as const
const admin = { minimumRole: 'admin', principalKinds: ['session'] } as const
/** What the public API also serves, to a personal API key or an OAuth app acting for a member. */
const reader = {
  minimumRole: 'member',
  requiresSeat: true,
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
  oauthScope: 'api:read',
} as const

/**
 * A meeting belongs to the person who recorded it, so membership only admits the caller; each
 * query decides which meetings they reach.
 */
export const meetingOperations = {
  start: defineOrganizationOperation({
    id: 'organization.meetings.start',
    capability: 'meetings.record',
    ...member,
  }),
  // audit-exempt: stores a call's speech and speakers as they arrive; no access or setting changes.
  append: defineOrganizationOperation({
    id: 'organization.meetings.append',
    capability: 'meetings.record',
    ...member,
  }),
  heartbeat: defineOrganizationOperation({
    id: 'organization.meetings.heartbeat',
    capability: 'meetings.record',
    ...member,
  }),
  resume: defineOrganizationOperation({
    id: 'organization.meetings.resume',
    capability: 'meetings.record',
    ...member,
  }),
  /**
   * Not organization-scoped, as the extension names no organization: it finds the caller's own
   * recording, and stores through {@link meetingOperations.append} in that recording's.
   */
  // audit-exempt: stores a call's speech and speakers as they arrive; no access or setting changes.
  // permission-group-exempt: what it stores is authorized as append, which requires meetings.record.
  recordMeetSpeakers: defineOperation({
    id: 'meetings.meet_speakers.record',
    principalKinds: ['session'],
    capability: 'none',
  }),
  readRecordingPolicy: defineOrganizationOperation({
    id: 'organization.meetings.recording_policy.read',
    pageRead: true,
    capability: 'meetings.record',
    ...member,
  }),
  // permission-group-exempt: a recording can always be ended, even once recording is withdrawn.
  stop: defineOrganizationOperation({
    id: 'organization.meetings.stop',
    capability: 'none',
    ...recorder,
  }),
  // permission-group-exempt: audio of a recording already ended is reported, as its Stop is.
  reportAudio: defineOrganizationOperation({
    id: 'organization.meetings.audio.report',
    capability: 'none',
    ...recorder,
  }),
  // permission-group-exempt: people see only meetings they recorded or were given.
  list: defineOrganizationOperation({
    id: 'organization.meetings.list',
    capability: 'none',
    ...reader,
  }),
  // permission-group-exempt: people see only meetings they recorded or were given.
  get: defineOrganizationOperation({
    id: 'organization.meetings.get',
    capability: 'none',
    ...reader,
  }),
  // permission-group-exempt: people read only meetings they recorded or were given.
  readTranscript: defineOrganizationOperation({
    id: 'organization.meetings.transcript.read',
    capability: 'none',
    ...reader,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  rename: defineOrganizationOperation({
    id: 'organization.meetings.rename',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  nameSpeaker: defineOrganizationOperation({
    id: 'organization.meetings.speaker.name',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people read only their own calendar, for a meeting they recorded.
  listCalendarEvents: defineOrganizationOperation({
    id: 'organization.meetings.calendar_events.list',
    capability: 'none',
    ...member,
  }),
  /** What is about to begin on the person's own calendar, for the recorder to offer to record. */
  listUpcomingCalendarEvents: defineOrganizationOperation({
    id: 'organization.meetings.upcoming_events.list',
    pageRead: true,
    capability: 'meetings.record',
    ...member,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  linkCalendarEvent: defineOrganizationOperation({
    id: 'organization.meetings.calendar_event.link',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  unlinkCalendarEvent: defineOrganizationOperation({
    id: 'organization.meetings.calendar_event.unlink',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  delete: defineOrganizationOperation({
    id: 'organization.meetings.delete',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  restore: defineOrganizationOperation({
    id: 'organization.meetings.restore',
    capability: 'none',
    ...member,
  }),
  openSpeechSession: defineOrganizationOperation({
    id: 'organization.meetings.speech_session.open',
    capability: 'meetings.record',
    ...member,
  }),
  // permission-group-exempt: people share only meetings they recorded.
  listShares: defineOrganizationOperation({
    id: 'organization.meetings.shares.list',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: the application enforces organization.member_directory for ordinary members.
  share: defineOrganizationOperation({
    id: 'organization.meetings.shares.add',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people share only meetings they recorded.
  unshare: defineOrganizationOperation({
    id: 'organization.meetings.shares.remove',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people share only meetings they recorded.
  resendShareEmail: defineOrganizationOperation({
    id: 'organization.meetings.shares.resend_email',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: meeting settings use administrator authority.
  readSettings: defineOrganizationOperation({
    id: 'organization.meetings.settings.read',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: meeting settings use administrator authority.
  updateSettings: defineOrganizationOperation({
    id: 'organization.meetings.settings.update',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: people change only meetings they recorded.
  retrySummary: defineOrganizationOperation({
    id: 'organization.meetings.summary.retry',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people open only documents of meetings they own.
  readDocument: defineOrganizationOperation({
    id: 'organization.meetings.documents.read',
    capability: 'none',
    ...relay,
  }),
  // permission-group-exempt: people edit only documents of meetings they own.
  updateDocument: defineOrganizationOperation({
    id: 'organization.meetings.documents.update',
    capability: 'none',
    ...relay,
  }),
  openChat: defineOrganizationOperation({
    id: 'organization.meetings.chat.open',
    capability: 'copilot.use',
    ...member,
  }),
} as const
