import { db } from '@sim/db'
import { meeting, meetingShare, member, organization } from '@sim/db/schema'
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { memberUsesSeat } from '@/lib/billing/organizations/seat-usage'
import { requireOrganizationSubjectMembership } from '@/lib/core/application/organization-authorization'
import type { DbTransaction } from '@/lib/db/types'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { transcriptCutoff } from '@/lib/meetings/retention'
import { parseMeetingSettings } from '@/lib/meetings/settings'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

/** An organization's rules for reading its meetings, as they stand now. */
interface MeetingPolicy {
  transcriptSharing: boolean
  /** Transcripts of meetings that started before this are no longer readable. */
  transcriptCutoff: Date | null
}

/** A person whose membership of the organization has been authorized. */
export interface MeetingActor {
  userId: string
  organizationId: string
}

export interface MeetingReader extends MeetingActor {
  policy: MeetingPolicy
}

/**
 * Checks the membership again and holds it until commit, for a write that would otherwise survive
 * the person leaving, or becoming Search-only, at the same moment.
 */
export async function holdMembership(
  tx: DbTransaction,
  { userId, organizationId }: MeetingActor
): Promise<void> {
  await requireOrganizationSubjectMembership(
    authenticatedPerson(userId),
    organizationId,
    'member',
    'none',
    undefined,
    {
      executor: tx,
      forShare: true,
      requiresSeat: true,
    }
  )
}

/** Which of these people are members who can use Meetings, each held until commit as {@link holdMembership} does. */
export async function holdMembers(
  tx: DbTransaction,
  organizationId: string,
  userIds: string[]
): Promise<string[]> {
  const rows = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, organizationId),
        inArray(member.userId, userIds),
        memberUsesSeat
      )
    )
    .orderBy(asc(member.userId))
    .for('share')
  return rows.map((row) => row.userId)
}

/** A setting that does not fit its schema throws, so a bad one never widens who can read. */
async function loadMeetingPolicy(organizationId: string): Promise<MeetingPolicy> {
  const [row] = await db
    .select({
      settings: organization.meetingSettings,
      retention: organization.dataRetentionSettings,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!row) throw new MeetingNotFoundError()
  return {
    transcriptSharing: parseMeetingSettings(row.settings).transcriptSharing,
    transcriptCutoff: transcriptCutoff(row.retention),
  }
}

export async function loadMeetingReader({
  userId,
  organizationId,
}: MeetingActor): Promise<MeetingReader> {
  return { userId, organizationId, policy: await loadMeetingPolicy(organizationId) }
}

/** Meetings this person recorded in this organization or imported into it, deleted ones included. */
export function ownedMeetings({ userId, organizationId }: MeetingActor): SQL | undefined {
  return and(eq(meeting.ownerUserId, userId), eq(meeting.organizationId, organizationId))
}

/** An array, not EXISTS, so that the planner can reach the meetings through their ids. */
function sharedWith(userId: string): SQL {
  const ids = db
    .select({ id: meetingShare.meetingId })
    .from(meetingShare)
    .where(eq(meetingShare.userId, userId))
  return sql`${meeting.id} = ANY(ARRAY(${ids}))`
}

function live(organizationId: string): SQL | undefined {
  return and(eq(meeting.organizationId, organizationId), isNull(meeting.deletedAt))
}

/** Meetings other people shared with this person. */
export function sharedMeetings({ userId, organizationId }: MeetingActor): SQL | undefined {
  return and(live(organizationId), ne(meeting.ownerUserId, userId), sharedWith(userId))
}

/**
 * Not a Search-only member, whose access leaves Meetings out. Part of the query that reads the
 * meetings, which looks the member up once and asks nothing more.
 */
function mayUseMeetings({ userId, organizationId }: MeetingActor): SQL {
  return notExists(
    db
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
          not(memberUsesSeat)
        )
      )
  )
}

/**
 * The meetings a person may open: their own and those shared with them, unless deleted. Opening
 * one includes its summary; {@link transcriptUnavailable} decides the transcript, and only the
 * owner ever reads notes.
 */
export function readableMeetings(actor: MeetingActor): SQL | undefined {
  const { userId, organizationId } = actor
  return and(
    live(organizationId),
    or(eq(meeting.ownerUserId, userId), sharedWith(userId)),
    mayUseMeetings(actor)
  )
}

/**
 * Why a person who may open a meeting may not read its transcript, or null when they may. An
 * `imported` meeting never had one to withhold or delete. This is the only place that decides it,
 * for single meetings and for queries across many.
 */
export function transcriptUnavailable({
  userId,
  policy,
}: MeetingReader): SQL<'imported' | 'retention' | 'sharing_off' | null> {
  const expired = or(
    isNotNull(meeting.transcriptDeletedAt),
    policy.transcriptCutoff ? lt(meeting.startedAt, policy.transcriptCutoff) : undefined
  )
  const unshared = policy.transcriptSharing ? sql`false` : ne(meeting.ownerUserId, userId)
  return sql`CASE WHEN ${isNotNull(meeting.importSource)} THEN 'imported' WHEN ${expired} THEN 'retention' WHEN ${unshared} THEN 'sharing_off' END`
}

/** The organization whose rules decide who reaches a meeting. Knowing it grants nothing. */
export async function findMeetingOrganizationId(meetingId: string): Promise<string | null> {
  const [row] = await db
    .select({ organizationId: meeting.organizationId })
    .from(meeting)
    .where(eq(meeting.id, meetingId))
  return row?.organizationId ?? null
}
