import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

const member = { minimumRole: 'member', principalKinds: ['session'] } as const

/**
 * A meeting belongs to the person who recorded it, so membership only admits the caller; each
 * query decides which meetings they reach.
 */
export const meetingOperations = {
  // permission-group-exempt: the organization's `meetings` flag gates recording.
  start: defineOrganizationOperation({
    id: 'organization.meetings.start',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: the organization's `meetings` flag gates recording.
  append: defineOrganizationOperation({
    id: 'organization.meetings.append',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: the organization's `meetings` flag gates recording.
  heartbeat: defineOrganizationOperation({
    id: 'organization.meetings.heartbeat',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: the organization's `meetings` flag gates recording.
  resume: defineOrganizationOperation({
    id: 'organization.meetings.resume',
    capability: 'none',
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
    ...member,
  }),
  // permission-group-exempt: people see only meetings they recorded or were given.
  get: defineOrganizationOperation({
    id: 'organization.meetings.get',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people read only meetings they recorded or were given.
  readTranscript: defineOrganizationOperation({
    id: 'organization.meetings.transcript.read',
    capability: 'none',
    ...member,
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
  // permission-group-exempt: the organization's `meetings` flag gates recording.
  openSpeechSession: defineOrganizationOperation({
    id: 'organization.meetings.speech_session.open',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people share only meetings they recorded.
  listShares: defineOrganizationOperation({
    id: 'organization.meetings.shares.list',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people share only meetings they recorded.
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
} as const
