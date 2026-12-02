import { isValidTimezone } from '@sim/utils/timezone'
import { z } from 'zod'

export const PEOPLE_SEARCH_MAX_LENGTH = 200
/** Words a people search matches; later words are ignored. */
export const PEOPLE_SEARCH_MAX_TERMS = 8
export const PEOPLE_ID_MAX_LENGTH = 255
export const PEOPLE_DEPARTMENT_KEY_PATTERN = /^[0-9a-f]{64}$/
export const PROFILE_TEXT_MAX_LENGTH = 200
export const DIRECTORY_TEXT_MAX_LENGTH = 2048

/**
 * Directory display text cut to {@link DIRECTORY_TEXT_MAX_LENGTH} characters, counted as Postgres
 * `left` counts them so a provider read and a SCIM read shorten the same value alike.
 */
export function truncateDirectoryText(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length <= DIRECTORY_TEXT_MAX_LENGTH) return trimmed
  return Array.from(trimmed).slice(0, DIRECTORY_TEXT_MAX_LENGTH).join('').trimEnd()
}

/**
 * A date with one separator throughout, optionally followed by a real time of day and offset,
 * which are checked and then dropped.
 */
const ISO_DATE =
  /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/
const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/

function calendarDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day))
  const real =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  if (!real || year < 1900 || year > 2100) return null
  return date.toISOString().slice(0, 10)
}

/**
 * A start date as HR systems export it: `2024-01-31` (optionally with a time, which is
 * dropped), `2024/1/31`, or the US `1/31/2024`. Anything else, including two-digit years and
 * day-first dates, is refused rather than guessed, and so is a date that doesn't exist.
 */
export function parseStartDate(value: string | null | undefined): string | null {
  if (!value) return null
  const iso = ISO_DATE.exec(value.trim())
  if (iso) return calendarDate(Number(iso[1]), Number(iso[3]), Number(iso[4]))
  const us = US_DATE.exec(value.trim())
  if (us) return calendarDate(Number(us[3]), Number(us[1]), Number(us[2]))
  return null
}

/** Longest IANA time zone name accepted from a directory source. */
const TIME_ZONE_MAX_LENGTH = 64

/** An IANA time zone a source records, such as `America/Los_Angeles`; anything else is dropped. */
export function directoryTimeZone(value: string | null | undefined): string | null {
  const zone = value?.trim()
  return zone && zone.length <= TIME_ZONE_MAX_LENGTH && isValidTimezone(zone) ? zone : null
}

const profileTextSchema = z
  .string()
  .trim()
  .max(PROFILE_TEXT_MAX_LENGTH, `Use at most ${PROFILE_TEXT_MAX_LENGTH} characters`)
  .transform((value) => value || null)
  .nullable()

/** A profile as an admin edits it, shared by the API contract and the editor; `null` means not recorded. */
export const memberProfileFieldsSchema = z
  .object({
    title: profileTextSchema,
    department: profileTextSchema,
    location: profileTextSchema,
    /** A calendar date, `YYYY-MM-DD`. */
    startDate: z
      .string()
      .trim()
      .transform((value, context) => {
        if (!value) return null
        const date = parseStartDate(value)
        if (!date) {
          context.addIssue({ code: 'custom', message: 'Use a date like 2024-01-31' })
          return z.NEVER
        }
        return date
      })
      .nullable(),
    managerMemberId: z.string().min(1).max(PEOPLE_ID_MAX_LENGTH).nullable(),
  })
  .strict()

export type MemberProfileFields = z.output<typeof memberProfileFieldsSchema>
