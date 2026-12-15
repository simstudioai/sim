import { sha256Hex } from '@sim/security/hash'
import { compareStrings, normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { PEOPLE_IMPORT_MAX_ROWS, type PeopleImportBody } from '@/lib/api/contracts/people'
import type { DirectoryIssueField } from '@/lib/api/contracts/people-sync'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { validateOktaDomain } from '@/lib/core/security/input-validation'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { managerFinder } from '@/lib/people/manager-reference'
import {
  checkedDirectoryNextLink,
  MAX_NEXT_LINK_LENGTH,
  readDirectoryResponse,
} from '@/lib/people/sync/provider-request'
import type { DirectoryPerson } from '@/lib/people/sync/types'
import {
  DIRECTORY_TEXT_MAX_LENGTH,
  directoryTimeZone,
  parseStartDate,
  truncateDirectoryText,
} from '@/lib/people/validation'

type ProviderInput = Extract<PeopleImportBody, { source: 'okta' | 'entra' }>

const PAGE_SIZE = 200
const MAX_PAGES = 100
const MAX_IMPORT_PROFILE_BYTES = 32 * 1024 * 1024
const IMPORT_TIMEOUT_MS = 60_000
/** Identifying text (emails, usernames, IDs, dates, zones): too long means unusable, never shortened. */
const optionalText = z.string().trim().max(DIRECTORY_TEXT_MAX_LENGTH).nullish()
/** Display text (names, titles, departments, places): a long value is shortened, not dropped. */
const displayText = z.string().transform(truncateDirectoryText).nullish()
const id = z.string().min(1).max(512)
const managerRef = z.object({ id }).nullish()
const oktaPage = z
  .array(
    z.object({
      id,
      status: z.string(),
      // A clearable field is read per account after the page parses, so one unusable value
      // clears that field instead of failing the whole page.
      profile: z.object({
        displayName: displayText.catch(null),
        firstName: displayText.catch(null),
        lastName: displayText.catch(null),
        email: z.unknown(),
        login: optionalText.catch(null),
        title: z.unknown(),
        department: z.unknown(),
        city: z.unknown(),
        state: z.unknown(),
        countryCode: z.unknown(),
        managerId: z.unknown(),
        employeeNumber: optionalText.catch(null),
        timezone: optionalText.catch(null),
        costCenter: displayText.catch(null),
        division: displayText.catch(null),
        userType: displayText.catch(null),
        // Okta has no standard start date; these are the custom attribute names HR feeds use.
        startDate: optionalText.catch(null),
        hireDate: optionalText.catch(null),
      }),
    })
  )
  .max(PAGE_SIZE)
const entraPage = z.object({
  value: z
    .array(
      z.object({
        id,
        accountEnabled: z.boolean(),
        displayName: displayText.catch(null),
        mail: z.unknown(),
        userPrincipalName: optionalText.catch(null),
        jobTitle: z.unknown(),
        department: z.unknown(),
        officeLocation: z.unknown(),
        employeeHireDate: optionalText.catch(null),
        employeeOrgData: z
          .object({ costCenter: displayText.catch(null), division: displayText.catch(null) })
          .nullish()
          .catch(null),
        employeeType: displayText.catch(null),
        manager: z.unknown(),
      })
    )
    .max(PAGE_SIZE),
  '@odata.nextLink': z.string().min(1).max(MAX_NEXT_LINK_LENGTH).optional(),
})

/**
 * The address an account is keyed by: its email, or its login when it has none. An unreadable
 * email is not replaced by the login; it stays empty, so publication treats it as invalid.
 */
function accountEmail(email: unknown, login: string | null | undefined) {
  const parsed = optionalText.safeParse(email)
  return parsed.success ? normalizeEmail(parsed.data || login || '') : ''
}

/** Reads one account's clearable fields, recording each field the source returned unusable once. */
function fieldReader() {
  const cleared: DirectoryIssueField[] = []
  const read = <S extends z.ZodType>(
    value: unknown,
    schema: S,
    field: DirectoryIssueField
  ): NonNullable<z.output<S>> | null => {
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data ?? null
    if (!cleared.includes(field)) cleared.push(field)
    return null
  }
  return { cleared, read }
}

type DirectoryAccess =
  | { source: 'okta'; domain: string; token: string }
  | { source: 'entra'; token: string }

/**
 * Okta statuses of people who still work here: signed in, awaiting activation, or briefly locked out
 * of sign-in. Staged, suspended and deprovisioned accounts stay out of the chart.
 */
const OKTA_CURRENT_STATUSES = [
  'ACTIVE',
  'PROVISIONED',
  'RECOVERY',
  'PASSWORD_EXPIRED',
  'LOCKED_OUT',
]

function usersEndpoint(input: DirectoryAccess, appOnly: boolean): URL {
  if (input.source === 'entra') {
    const url = new URL(microsoftGraphUrl('/v1.0/users'))
    url.searchParams.set(
      '$select',
      'id,displayName,mail,userPrincipalName,accountEnabled,jobTitle,department,officeLocation,employeeHireDate,employeeOrgData,employeeType'
    )
    if (appOnly) url.searchParams.set('$filter', 'accountEnabled eq true')
    else url.searchParams.set('$expand', 'manager($select=id)')
    url.searchParams.set('$top', String(PAGE_SIZE))
    return url
  }
  const url = new URL(`https://${oktaDirectoryHost(input.domain)}/api/v1/users`)
  url.searchParams.set(
    'filter',
    OKTA_CURRENT_STATUSES.map((status) => `status eq "${status}"`).join(' or ')
  )
  url.searchParams.set('limit', String(PAGE_SIZE))
  return url
}

/** Only HTTPS Okta tenant hosts can receive directory credentials. */
export function oktaDirectoryHost(domain: string): string {
  try {
    const normalized = domain.trim().toLowerCase()
    if (normalized.startsWith('http://')) throw new Error()
    return validateOktaDomain(normalized)
  } catch {
    throw new OrchestrationError(
      'validation',
      'Enter your HTTPS Okta organization domain, such as example.okta.com.'
    )
  }
}

function oktaNextLink(header: string | null): string | undefined {
  if (header === null) return undefined
  let next: string | undefined
  for (const part of header.split(/,\s*(?=<)/)) {
    const link = /^\s*<([^<>]+)>\s*;(.*)$/.exec(part)
    const relation = link && /(?:^|;)\s*rel\s*=\s*(?:"([^"]+)"|([\w.-]+))\s*(?:;|$)/i.exec(link[2])
    if (!link || !relation)
      throw new OrchestrationError('validation', 'Okta returned an invalid pagination link.')
    if (!(relation[1] ?? relation[2]).toLowerCase().split(/\s+/).includes('next')) continue
    if (next)
      throw new OrchestrationError(
        'validation',
        'Okta returned more than one next pagination link.'
      )
    next = link[1]
  }
  return next
}

/**
 * One page of active accounts. App-only Entra reads take reporting lines from each manager's
 * direct reports instead, so they leave each account's own manager unread.
 */
function parseDirectoryPage(
  source: ProviderInput['source'],
  data: unknown,
  link: string | null,
  appOnly: boolean
) {
  if (source === 'entra') {
    const page = entraPage.safeParse(data)
    if (!page.success)
      throw new OrchestrationError(
        'validation',
        'Microsoft Graph returned an incomplete directory page. Check User.Read.All access.'
      )
    const profiles: DirectoryPerson[] = page.data.value
      .filter((person) => person.accountEnabled)
      .map((person) => {
        const { cleared, read } = fieldReader()
        const mail = optionalText.safeParse(person.mail).data
        return {
          externalId: person.id,
          name: person.displayName || mail || person.userPrincipalName || person.id,
          email: accountEmail(person.mail, person.userPrincipalName),
          login: person.userPrincipalName || null,
          employeeNumber: null,
          title: read(person.jobTitle, displayText, 'title') || null,
          department: read(person.department, displayText, 'department') || null,
          location: read(person.officeLocation, displayText, 'location') || null,
          startDate: parseStartDate(person.employeeHireDate),
          timezone: null,
          costCenter: person.employeeOrgData?.costCenter || null,
          division: person.employeeOrgData?.division || null,
          employeeType: person.employeeType || null,
          managerExternalId: appOnly
            ? null
            : (read(person.manager, managerRef, 'manager')?.id ?? null),
          clearedFields: cleared,
        }
      })
    return { profiles, next: page.data['@odata.nextLink'] }
  }
  const page = oktaPage.safeParse(data)
  if (!page.success)
    throw new OrchestrationError('validation', 'Okta returned an incomplete directory page.')
  const profiles: DirectoryPerson[] = page.data
    .filter((person) => OKTA_CURRENT_STATUSES.includes(person.status))
    .map(({ id, profile }) => {
      const { cleared, read } = fieldReader()
      const place = [profile.city, profile.state, profile.countryCode].map((part) =>
        read(part, displayText, 'location')
      )
      return {
        externalId: id,
        name:
          profile.displayName ||
          truncateDirectoryText([profile.firstName, profile.lastName].filter(Boolean).join(' ')) ||
          optionalText.safeParse(profile.email).data ||
          profile.login ||
          id,
        email: accountEmail(profile.email, profile.login),
        login: profile.login || null,
        employeeNumber: profile.employeeNumber || null,
        title: read(profile.title, displayText, 'title') || null,
        department: read(profile.department, displayText, 'department') || null,
        location: cleared.includes('location')
          ? null
          : truncateDirectoryText(place.filter(Boolean).join(', ')) || null,
        startDate: parseStartDate(profile.startDate) ?? parseStartDate(profile.hireDate),
        timezone: directoryTimeZone(profile.timezone),
        costCenter: profile.costCenter || null,
        division: profile.division || null,
        employeeType: profile.userType || null,
        managerExternalId: appOnly
          ? null
          : read(profile.managerId, optionalText, 'manager') || null,
        clearedFields: cleared,
      }
    })
  return { profiles, next: oktaNextLink(link) }
}

/** Reads one page and validates both the saved checkpoint and the provider's proposed continuation. */
export function externalDirectoryUsers(input: DirectoryAccess, appOnly = false) {
  const endpoint = usersEndpoint(input, appOnly)
  const authorization = `${input.source === 'okta' ? 'SSWS' : 'Bearer'} ${input.token}`
  return {
    sourceId: endpoint.origin,
    async users(cursor: string | null, signal?: AbortSignal) {
      const url = cursor === null ? endpoint : checkedDirectoryNextLink(cursor, endpoint)
      const { data, link } = await readDirectoryResponse(url, {
        signal,
        headers: { Authorization: authorization, Accept: 'application/json' },
      })
      const page = parseDirectoryPage(input.source, data, link, appOnly)
      const next = page.next ? checkedDirectoryNextLink(page.next, endpoint).href : null
      if (next === url.href)
        throw new OrchestrationError('validation', 'The directory repeated its pagination link.')
      return { people: page.profiles, next }
    },
  }
}

export async function readProviderProfiles(input: ProviderInput & { organizationId: string }) {
  const reader = externalDirectoryUsers(input)
  const signal = AbortSignal.timeout(IMPORT_TIMEOUT_MS)
  const seen = new Set<string | null>()
  const profiles = new Map<string, DirectoryPerson>()
  let bytes = 0
  let cursor: string | null = null
  do {
    if (seen.has(cursor) || seen.size >= MAX_PAGES)
      throw new OrchestrationError(
        'validation',
        'Directory pagination did not finish. Use Directory sync for a large directory.'
      )
    seen.add(cursor)
    const page = await reader.users(cursor, signal)
    if (profiles.size + page.people.length > PEOPLE_IMPORT_MAX_ROWS)
      throw new OrchestrationError(
        'validation',
        'One-time imports support up to 10,000 people. Use Directory sync for a larger directory.'
      )
    for (const person of page.people) {
      if (profiles.has(person.externalId))
        throw new OrchestrationError(
          'validation',
          'The directory changed during pagination. Try the import again.'
        )
      bytes += Buffer.byteLength(JSON.stringify(person))
      if (bytes > MAX_IMPORT_PROFILE_BYTES)
        throw new OrchestrationError(
          'validation',
          'This directory exceeds the one-time import size limit. Use Directory sync or import a smaller file.'
        )
      profiles.set(person.externalId, person)
    }
    cursor = page.next
  } while (cursor !== null)
  const ordered = [...profiles.values()].sort(
    (left, right) =>
      compareStrings(left.email, right.email) || compareStrings(left.externalId, right.externalId)
  )
  const findManager = managerFinder(ordered)
  const rows = ordered.map((person) => {
    const row: Record<string, string> = { email: person.email }
    if (person.title) row.title = person.title
    if (person.department) row.department = person.department
    if (person.location) row.location = person.location
    if (person.managerExternalId) {
      const manager = findManager(person.managerExternalId)
      if (manager !== person) row.managerEmail = manager?.email || '(unavailable in this directory)'
    }
    return row
  })
  return {
    headers: ['email', 'title', 'department', 'location', 'managerEmail'],
    rows,
    sourceId: reader.sourceId,
  }
}

/** Binds confirmation to the same organization, connection and projected directory rows as the preview. */
export function verifyDirectoryPreview(
  input: Extract<PeopleImportBody, { source: string }> & { organizationId: string },
  sourceId: string,
  rows: readonly Record<string, string>[]
): string {
  const previewDigest = sha256Hex(
    JSON.stringify([
      input.organizationId,
      input.source,
      sourceId,
      ...rows.map((row) => sha256Hex(JSON.stringify(row))),
    ])
  )
  if (input.apply && input.previewDigest !== previewDigest) {
    throw new OrchestrationError(
      'conflict',
      'The directory changed since your preview. Preview the import again before applying it.'
    )
  }
  return previewDigest
}
