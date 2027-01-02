import {
  MEET_SPEAKERS_PATH,
  meetSpeakersAnswerSchema,
  meetSpeakersSchema,
} from '@sim/browser-extension-protocol'
import { IMPORT_SOURCES, MEETING_CALL_SURFACES } from '@sim/db/constants'
import { toWellFormed } from '@sim/utils/string'
import { isValidTimezone } from '@sim/utils/timezone'
import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import {
  MEETING_AUDIO_MAX_BYTES,
  MEETING_AUDIO_TIMELINE_MAX,
  MEETING_MAX_DURATION_MS,
  MEETING_SEARCH_MAX_LENGTH,
  MEETING_SEGMENT_BATCH_MAX,
  MEETING_SEGMENT_TEXT_MAX_LENGTH,
  MEETING_SEQ_MAX,
  MEETING_SPEAKER_BATCH_MAX,
  MEETING_SPEAKER_NAME_MAX_LENGTH,
  MEETING_SPEAKER_TURN_BATCH_MAX,
  MEETING_SPEAKERS_MAX,
  MEETING_TITLE_MAX_LENGTH,
} from '@/lib/meetings/constants'

const MAX_CAPTURE = 1_000

export const organizationMeetingsParams = z.object({ id: organizationIdSchema })
export const meetingParams = organizationMeetingsParams.extend({ meetingId: z.uuid() })

export const capture = z.number().int().min(1).max(MAX_CAPTURE)
const seq = z.number().int().min(0).max(MEETING_SEQ_MAX)
const offsetMs = z
  .number()
  .transform((ms) => Math.min(Math.max(Math.round(ms), 0), MEETING_MAX_DURATION_MS))
const deviceId = z.uuid()
/** PostgreSQL text cannot hold a NUL. */
const withoutNul = (value: string) => value.replaceAll('\u0000', '')
const title = z
  .string()
  .transform(withoutNul)
  .pipe(z.string().trim().min(1).max(MEETING_TITLE_MAX_LENGTH))
const status = z.enum(['recording', 'paused', 'processing', 'ready', 'failed'])
const track = z.enum(['me', 'others'])
/** A voice speech-to-text told apart on the other people's track, as the recorder numbers it. */
const speakerLabel = z.string().regex(/^Speaker [1-9]\d{0,2}$/)
/** What a voice is called, as its owner, the meeting app or speech-to-text gave it. */
const speakerName = z
  .string()
  .transform(withoutNul)
  .pipe(z.string().trim().min(1).max(MEETING_SPEAKER_NAME_MAX_LENGTH))
const timeZone = z.string().max(100).refine(isValidTimezone, 'Unknown time zone')
const calendarIdentifier = z.string().min(1).max(1024)

/** Names an event on one of the person's calendars. */
export const calendarEventReferenceSchema = z.object({
  provider: z.enum(['google', 'microsoft']),
  calendarId: calendarIdentifier,
  eventId: calendarIdentifier,
})
/** The app whose call chat the recorder posted the organization's notice in, before it started. */
const callNoticePostedIn = z.enum(MEETING_CALL_SURFACES)

/**
 * Someone the meeting app showed speaking (`speaking`), or in a call of two (`roster`), from
 * `startMs` to `endMs` in meeting time.
 */
const speakerTurn = z.object({
  kind: z.enum(['speaking', 'roster']),
  name: speakerName,
  startMs: offsetMs,
  endMs: offsetMs,
})

const recordingSchema = z.object({
  id: z.string(),
  title: z.string(),
  status,
  capture: z.number().int(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  /**
   * What the meeting's speech sessions should be biased toward now, as its event links and its
   * title changes. Only a heartbeat sends it; absent means no change.
   */
  keyterms: z.array(z.string()).optional(),
})
const recordingResponse = {
  mode: 'json' as const,
  schema: z.object({ meeting: recordingSchema }),
}

/**
 * A line as the recorder heard it. Text and offsets come from speech-to-text, so they are repaired
 * rather than refused: the recorder waits for every line before it ends a meeting. The fields the
 * recorder itself writes must be right.
 */
const lineSchema = z
  .object({
    seq,
    capture,
    kind: z.enum(['speech', 'gap']),
    track,
    text: z
      .string()
      .transform((value) =>
        toWellFormed(withoutNul(value).slice(0, MEETING_SEGMENT_TEXT_MAX_LENGTH))
      ),
    startMs: offsetMs,
    endMs: offsetMs,
  })
  .transform((line) => ({
    ...line,
    text: line.kind === 'gap' ? '' : line.text,
    endMs: Math.max(line.startMs, line.endMs),
  }))

const meetingConflictSchema = z.object({
  error: z.string(),
  /**
   * - `recording_elsewhere`: the person is already recording another meeting.
   * - `stopped_elsewhere`: recording moved to another Mac.
   * - `stopped`: this recording has ended.
   * - `superseded`: the message is from before the meeting was resumed, and it is still recording.
   * - `not_recording`: it is paused, or was ended while its Mac was offline. Try again once a
   *   heartbeat says it is recording.
   * - `not_resumable`: the meeting can't be continued; a new one can be started.
   */
  reason: z.enum([
    'recording_elsewhere',
    'stopped_elsewhere',
    'stopped',
    'superseded',
    'not_recording',
    'not_resumable',
  ]),
  activeMeeting: z
    .object({
      id: z.string(),
      title: z.string(),
      startedAt: z.iso.datetime(),
      onThisDevice: z.boolean(),
    })
    .optional(),
})
export type MeetingConflict = z.output<typeof meetingConflictSchema>

/** Any refusal of a recorder request; `reason` comes with a 409. A 410 means discard its lines. */
export const recorderError = z.union([meetingConflictSchema, z.object({ error: z.string() })])

export const startMeetingContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings',
  params: organizationMeetingsParams,
  body: z.object({
    id: z.uuid(),
    title: title.optional(),
    timeZone,
    deviceId,
    takeover: z.boolean().default(false),
    /** The event the recorder offered to record, linked in place of the one Sim would choose. */
    calendarEvent: calendarEventReferenceSchema.optional(),
    callNoticePostedIn: callNoticePostedIn.optional(),
  }),
  response: recordingResponse,
  error: recorderError,
})

export const appendMeetingLinesContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/segments',
  params: meetingParams,
  body: z
    .object({
      lines: z.array(lineSchema).max(MEETING_SEGMENT_BATCH_MAX),
      /** Who speech-to-text has since decided spoke lines already stored. The last one sent holds. */
      speakers: z
        .array(z.object({ seq, label: speakerLabel }))
        .max(MEETING_SPEAKER_BATCH_MAX)
        .default([]),
      /**
       * What speech-to-text has inferred the voices are called, from what was said. The last name
       * sent for a voice holds, unless its owner named it.
       */
      speakerNames: z
        .array(z.object({ label: speakerLabel, name: speakerName }))
        .max(MEETING_SPEAKERS_MAX)
        .default([]),
      /**
       * Who the meeting app showed speaking, to name the voices by. Sent again, one is kept once;
       * one that ends no later than it starts, once its times are clamped, is dropped.
       */
      speakerTurns: z
        .array(speakerTurn)
        .max(MEETING_SPEAKER_TURN_BATCH_MAX)
        .default([])
        .transform((turns) => turns.filter(({ startMs, endMs }) => endMs > startMs)),
    })
    .refine(
      ({ lines, speakers, speakerNames, speakerTurns }) =>
        lines.length + speakers.length + speakerNames.length + speakerTurns.length > 0,
      { message: 'Send at least one line, speaker, speaker name or speaker turn' }
    ),
  response: {
    mode: 'json',
    schema: z.object({
      /** Safe to discard: stored, or past what one meeting's transcript keeps. */
      accepted: z.array(seq),
      /** Numbers already holding a different line; send these again under new numbers. */
      reused: z.array(seq),
    }),
  },
  error: recorderError,
})

/** The browser extension's account of who Google Meet showed speaking, for the call being recorded. */
export const recordMeetSpeakersContract = defineRouteContract({
  method: 'POST',
  path: MEET_SPEAKERS_PATH,
  body: meetSpeakersSchema,
  response: { mode: 'json', schema: meetSpeakersAnswerSchema },
})

export const meetingHeartbeatContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/heartbeat',
  params: meetingParams,
  body: z.object({ capture, status: z.enum(['recording', 'paused']) }),
  response: recordingResponse,
  error: recorderError,
})

export const stopMeetingContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/stop',
  params: meetingParams,
  body: z.object({
    capture,
    /**
     * The audio the recorder holds of this capture, which it uploads if Sim asks. Absent from
     * recorders that keep none, and from those before audio was kept.
     */
    audio: z
      .object({
        tracks: z
          .array(z.object({ track, bytes: z.number().int().min(1).max(MEETING_AUDIO_MAX_BYTES) }))
          .min(1)
          .max(2),
      })
      .optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      meeting: recordingSchema,
      /** Whether it can still go on, which depends on how it ended. */
      resumable: z.boolean(),
      /**
       * Where to upload the audio Sim will transcribe again. Absent when it wants none: the
       * recorder then deletes what it holds.
       */
      audio: z
        .object({
          uploads: z.array(
            z.object({
              track,
              url: z.string(),
              headers: z.record(z.string(), z.string()),
              expiresAt: z.iso.datetime(),
            })
          ),
        })
        .optional(),
    }),
  },
  error: recorderError,
})

/** Says whether a capture's audio was uploaded, for Sim to transcribe it again. */
export const reportMeetingAudioContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/audio',
  params: meetingParams,
  body: z.object({
    capture,
    track,
    /** `unavailable`: it will not be uploaded, so Sim goes on without it. */
    outcome: z.enum(['uploaded', 'unavailable']),
    /** How long the audio is. */
    durationMs: z.number().int().min(1).max(MEETING_MAX_DURATION_MS).optional(),
    bytes: z.number().int().min(1).max(MEETING_AUDIO_MAX_BYTES).optional(),
    /** Where each stretch of the file falls in the meeting, in file order. */
    timeline: z
      .array(
        z.object({
          fileMs: z.number().int().min(0).max(MEETING_MAX_DURATION_MS),
          meetingMs: z.number().int().min(0).max(MEETING_MAX_DURATION_MS),
        })
      )
      .min(1)
      .max(MEETING_AUDIO_TIMELINE_MAX)
      .optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      /** False when Sim no longer wants it; the recorder deletes it either way. */
      accepted: z.boolean(),
    }),
  },
  error: recorderError,
})

export const resumeMeetingContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/resume',
  params: meetingParams,
  body: z.object({ capture, deviceId, callNoticePostedIn: callNoticePostedIn.optional() }),
  response: {
    mode: 'json',
    schema: z.object({
      meeting: recordingSchema,
      /**
       * The lowest line number and speaker number nothing in the meeting holds. A capture
       * transcribed again took numbers the recorder does not know of.
       */
      nextSeq: z.number().int().min(0),
      nextSpeaker: z.number().int().min(1),
    }),
  },
  error: recorderError,
})

const ownerSchema = z.object({ id: z.string(), name: z.string() })

const meetingListItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  status,
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  deletedAt: z.iso.datetime().nullable(),
  gist: z.string().nullable(),
  owner: ownerSchema,
})
export type MeetingListItem = z.output<typeof meetingListItemSchema>

export const listMeetingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings',
  params: organizationMeetingsParams,
  query: z.object({
    view: z.enum(['mine', 'shared', 'deleted']).default('mine'),
    /** Matches meetings whose title or summary holds this text. */
    search: z.string().trim().max(MEETING_SEARCH_MAX_LENGTH).optional(),
    cursor: z.string().min(1).max(1024).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      meetings: z.array(meetingListItemSchema),
      nextCursor: z.string().nullable(),
    }),
  },
})

const attendeeSchema = z.object({
  email: z.string(),
  name: z.string().nullable(),
  isOrganizer: z.boolean(),
})

const meetingDetailSchema = z.object({
  id: z.string(),
  title: z.string(),
  status,
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  timeZone: z.string(),
  owner: ownerSchema,
  isOwner: z.boolean(),
  summary: z
    .object({
      gist: z.string(),
      body: z.string(),
      /**
       * Whether its owner changed it, so that writing it again would replace their edits. Defaults
       * for servers that predate it.
       */
      edited: z.boolean().default(false),
    })
    .nullable(),
  /** Why its summary failed, when its owner can have it fixed; null otherwise, and for everyone else. */
  summaryFailure: z.enum(['out_of_usage', 'model_unavailable']).nullable(),
  /** @deprecated Read `summaryFailure`; kept for pages and desktop windows opened on 0.9.85. */
  outOfUsage: z.boolean().optional(),
  /** The product it was imported from; null for one recorded in Sim. */
  importSource: z.enum(IMPORT_SOURCES).nullable(),
  /** Its owner's private notes; null when there are none, and always for everyone else. */
  notes: z.string().nullable(),
  /** The calendar event its owner linked it to. */
  calendarEvent: z
    .object({
      startsAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
      /** The event's title and invite text; null for everyone but the owner. */
      title: z.string().nullable(),
      description: z.string().nullable(),
    })
    .nullable(),
  /** The people invited to it, its organizer first. */
  attendees: z.array(attendeeSchema),
  /**
   * What the voices on the other people's track are called, where that is known: given by the
   * owner, or else shown speaking by the meeting app or inferred by speech-to-text, both of which
   * are `inferred`. Defaults for servers that predate it.
   */
  speakers: z
    .array(z.object({ label: z.string(), name: z.string(), source: z.enum(['inferred', 'owner']) }))
    .default([]),
  /** Why this reader cannot open the transcript; null when they can. */
  transcriptUnavailable: z.enum(['imported', 'sharing_off', 'retention']).nullable(),
  /** Where the transcript reached its size limit and ends; null when it did not. */
  transcriptFullAtMs: z.number().int().nullable(),
  /**
   * Goes up when lines were replaced by a second transcription, so what was read of the transcript
   * must be read again. Defaults for servers that predate it.
   */
  transcriptRevision: z.number().int().default(0),
  /**
   * Where the recorder first posted the organization's notice in the call's chat; null when it did
   * not, and for everyone but the owner. Defaults for servers that predate it.
   */
  callNotice: z
    .object({ postedIn: callNoticePostedIn, postedAt: z.iso.datetime() })
    .nullable()
    .default(null),
  /** For the owner's Mac to offer Resume; null for everyone else. */
  recorder: z.object({ deviceId: z.string(), capture: z.number().int() }).nullable(),
})
export type Meeting = z.output<typeof meetingDetailSchema>

export const meetingResponse = {
  mode: 'json' as const,
  schema: z.object({ meeting: meetingDetailSchema }),
}

export const getMeetingContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/[meetingId]',
  params: meetingParams,
  response: meetingResponse,
})

export const updateMeetingContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/meetings/[meetingId]',
  params: meetingParams,
  body: z.object({ title }),
  response: meetingResponse,
})

/** The owner names a voice, or with `name` null takes back the name they gave it. */
export const nameMeetingSpeakerContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/meetings/[meetingId]/speakers',
  params: meetingParams,
  body: z.object({ label: speakerLabel, name: speakerName.nullable() }),
  response: meetingResponse,
})

export const deleteMeetingContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/meetings/[meetingId]',
  params: meetingParams,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})

export const restoreMeetingContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/restore',
  params: meetingParams,
  response: meetingResponse,
})

const transcriptLineSchema = z.object({
  seq: z.number().int(),
  capture: z.number().int(),
  kind: z.enum(['speech', 'gap']),
  track: z.enum(['me', 'others']),
  speakerLabel: z.string().nullable(),
  /** What the voice is called, where known. Defaults for servers that predate it. */
  speakerName: z.string().nullable().default(null),
  text: z.string(),
  startMs: z.number().int(),
  endMs: z.number().int(),
})
export type TranscriptLine = z.output<typeof transcriptLineSchema>

export const readMeetingTranscriptContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/[meetingId]/transcript',
  params: meetingParams,
  query: z.object({ afterSeq: z.coerce.number().int().min(0).max(MEETING_SEQ_MAX).optional() }),
  response: {
    mode: 'json',
    schema: z.object({
      lines: z.array(transcriptLineSchema),
      nextAfterSeq: z.number().int().nullable(),
    }),
  },
})
