import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

const member = { minimumRole: 'member', principalKinds: ['session'] } as const
const admin = { minimumRole: 'admin', principalKinds: ['session'] } as const
/** What the public API also serves, to a personal API key or an OAuth app acting for a member. */
const reader = {
  minimumRole: 'member',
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
  readRecordingPolicy: defineOrganizationOperation({
    id: 'organization.meetings.recording_policy.read',
    capability: 'meetings.record',
    ...member,
  }),
  // permission-group-exempt: a recording can always be ended, even once recording is withdrawn.
  stop: defineOrganizationOperation({
    id: 'organization.meetings.stop',
    capability: 'none',
    ...member,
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
  openChat: defineOrganizationOperation({
    id: 'organization.meetings.chat.open',
    capability: 'copilot.use',
    ...member,
  }),
} as const
