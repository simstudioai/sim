import { type Principal, resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { compareStrings, truncateAtCodePoint } from '@sim/utils/string'
import { zonedWallClockToUtc } from '@sim/utils/timezone'
import type {
  HomeWidgetAccount,
  OrganizationHomeCalendar,
  OrganizationHomeCalendars,
  OrganizationHomeEmail,
} from '@/lib/api/contracts/organization-home'
import {
  loadAssistantIntegrationTools,
  loadAssistantProviderAccess,
} from '@/lib/assistant-actions/catalog'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import {
  type CredentialGroupProvider,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { listViewerOrganizationAccounts } from '@/lib/credential-groups/viewer-accounts'
import { ManagedOAuthCredentialError } from '@/lib/credentials/managed-oauth'
import { getOwnOrganizationManagedOAuthCredentials } from '@/lib/credentials/organization-managed'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import {
  type AccountTokenRead,
  createAccountTokenRead,
  type ProviderTokenInput,
} from '@/lib/organizations/home/account-token'
import {
  HOME_CALENDAR_EVENT_LIMIT,
  HOME_EMAIL_THREAD_LIMIT,
  HOME_TEXT_LIMITS,
  HOME_WIDGET_ACCOUNT_LIMIT,
} from '@/lib/organizations/home/limits'
import {
  type GmailThreadCursor,
  gmailThreadsStillNeeded,
  HOME_READ_TOOL_IDS,
  type HomeCalendarEvent,
  type HomeCalendarOption,
  type HomeCalendarWindow,
  type HomeEmailThread,
  HomeProviderReadError,
  listGoogleCalendars,
  listOutlookCalendars,
  readGmailThreads,
  readGoogleCalendarDay,
  readMoreGmailThreads,
  readOutlookCalendarDay,
  readOutlookMessages,
} from '@/lib/organizations/home/provider-reads'
import { canConnectSearchIntegrations } from '@/lib/organizations/surface'
import { createToolAccessGate } from '@/lib/permission-groups/operation-access'

const logger = createLogger('OrganizationHomeWidgets')

const READ_TIMEOUT_MS = 20_000

/**
 * Session-only, so no API key, delegated service or Copilot run can read a member's mail through
 * these. Both carry the capability behind the connected-accounts read that lists the same accounts.
 */
export const organizationHomeOperations = {
  readEmail: defineOrganizationOperation({
    id: 'organization_home.email.read',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  readCalendar: defineOrganizationOperation({
    id: 'organization_home.calendar.read',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
  listCalendars: defineOrganizationOperation({
    id: 'organization_home.calendars.list',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'integrations.manage',
  }),
} as const

const REAUTH_ERROR_CODES: ReadonlySet<ManagedOAuthCredentialError['code']> = new Set([
  'MANAGED_CREDENTIAL_NEEDS_REAUTH',
  'MANAGED_CREDENTIAL_REVOKED',
  'MANAGED_CREDENTIAL_INSUFFICIENT_SCOPE',
])

/** Sorts a failed read into the widget's states. Logs only its classification, never a response. */
function failedState(
  error: unknown,
  meta: { organizationId: string; credentialId: string; providerId: string }
): Exclude<HomeWidgetAccount['state'], 'ready' | 'not_read' | 'not_offered'> {
  if (error instanceof HomeProviderReadError && error.failure === 'needs_reauth')
    return 'needs_reauth'
  if (error instanceof ManagedOAuthCredentialError && REAUTH_ERROR_CODES.has(error.code))
    return 'needs_reauth'
  logger.warn('A Home widget could not read a connected account', {
    ...meta,
    reason:
      error instanceof HomeProviderReadError
        ? error.failure
        : error instanceof ManagedOAuthCredentialError
          ? error.code
          : error instanceof Error
            ? error.name
            : 'unknown',
    httpStatus: error instanceof HomeProviderReadError ? error.httpStatus : undefined,
  })
  return 'unavailable'
}

interface WidgetReadResult<T> {
  accounts: HomeWidgetAccount[]
  rows: (T & { credentialId: string })[]
}

/** One account's read: which grant it is, and how many accounts this widget read is sharing. */
interface ViewerAccountRead extends ProviderTokenInput {
  readableAccounts: number
  withToken: AccountTokenRead
}

/** A provider's read for a widget, and the tools whose requests it sends. */
interface ViewerAccountReader<T> {
  tools: readonly string[]
  read: (accessToken: string, account: ViewerAccountRead) => Promise<T[]>
}

/**
 * Reads the viewer's own accounts for a widget. The account list is scoped to the acting user's
 * enrollments and no input chooses which accounts are read, so a request cannot reach another
 * member's grant; each one then proves a verified owner and a live binding again before its token
 * is resolved.
 */
async function readViewerAccounts<T>(
  { context, principal }: { context: OrganizationMembershipContext; principal: Principal },
  readers: Partial<Record<CredentialGroupProvider, ViewerAccountReader<T>>>
): Promise<WidgetReadResult<T>> {
  const { organizationId, userId } = context
  // Only a member reading their own accounts: no other identity can be named as the reader.
  if (principal.kind !== 'session' || principal.userId !== userId)
    throw new OrchestrationError('forbidden', 'Only you can read your connected accounts')
  const attribution = resolvePrincipalAuditAttribution(principal)
  const [{ providers: allowed, config }, memberScoped] = await Promise.all([
    loadAssistantIntegrationTools({ organizationId, userId }),
    isKnowledgeMemberAccessAvailable({ organizationId }),
  ])
  // The member Integrations page's rule, less what the use case established before running this.
  if (!memberScoped || !canConnectSearchIntegrations(config))
    throw new OrchestrationError('forbidden', 'Integrations are not available to you here')
  // A provider counts as allowed while any of its tools is, so each read also checks its own tools.
  const isToolAllowed = createToolAccessGate(config?.deniedTools)
  // The boundary the assistant's direct tools answer to, which a widget must not sidestep. Read
  // fresh on each widget read, so a revoked approval or a tightened policy applies on the next one.
  const [owned, isProviderContentReadable] = await Promise.all([
    getOwnOrganizationManagedOAuthCredentials({ organizationId, userId }),
    loadAssistantProviderAccess(organizationId),
  ])
  // Owned credentials exclude one awaiting reconnection, so statuses are read after them: a
  // concurrent read that marks one `needs_reauth` in between shows here as needing reconnection,
  // never as an account not offered.
  const accounts = await listViewerOrganizationAccounts({ organizationId, userId })
  const candidates = accounts
    .flatMap((account) => {
      const provider = findCredentialGroupProviderFromProviderId(account.providerId)
      const reader = provider && readers[provider]
      if (!provider || !reader) return []
      const offered = allowed.includes(provider) && reader.tools.every(isToolAllowed)
      return [{ ...account, provider, offered, read: reader.read }]
    })
    .sort((left, right) => compareStrings(left.credentialId, right.credentialId))
  if (candidates.length === 0) return { accounts: [], rows: [] }
  const ownedIds = new Set(owned.map((credential) => credential.id))
  const readable = new Map(
    [...new Set(candidates.map((candidate) => candidate.providerId))].map((providerId) => [
      providerId,
      isProviderContentReadable(providerId),
    ])
  )

  /** Why an account may not be read, or `null` when it may: the one per-account gate. */
  const refusal = ({
    offered,
    providerId,
    status,
    credentialId,
  }: (typeof candidates)[number]): HomeWidgetAccount['state'] | null => {
    if (!offered || readable.get(providerId) !== true) return 'not_offered'
    if (status === 'needs_reauth') return 'needs_reauth'
    if (!ownedIds.has(credentialId)) return 'not_offered'
    return null
  }
  const toRead = new Set(
    candidates
      .filter((candidate) => refusal(candidate) === null)
      .slice(0, HOME_WIDGET_ACCOUNT_LIMIT)
      .map((candidate) => candidate.credentialId)
  )

  const results = await Promise.all(
    candidates.map(async (candidate) => {
      const { credentialId, displayName, providerId, read } = candidate
      const settled = (state: HomeWidgetAccount['state'], rows: T[] = []) => ({
        account: {
          credentialId,
          displayName: truncateAtCodePoint(displayName, HOME_TEXT_LIMITS.title, ''),
          state,
        },
        rows: rows.map((row) => ({ ...row, credentialId })),
      })
      const refused = refusal(candidate)
      if (refused) return settled(refused)
      if (!toRead.has(credentialId)) return settled('not_read')
      try {
        const tokenInput = { context, attribution, credentialId, providerId }
        const account = {
          ...tokenInput,
          readableAccounts: toRead.size,
          withToken: createAccountTokenRead(tokenInput),
        }
        return settled(
          'ready',
          await account.withToken((accessToken) => read(accessToken, account))
        )
      } catch (error) {
        return settled(failedState(error, { organizationId, credentialId, providerId }))
      }
    })
  )
  return {
    accounts: results.map((result) => result.account),
    rows: results.flatMap((result) => result.rows),
  }
}

interface GmailAccountCursor extends GmailThreadCursor {
  account: ViewerAccountRead
}

/**
 * Completes the merge a per-account budget started, so the rows match reading every thread of every
 * account: a busy mailbox still fills the list, and a quiet one leaves its share to the others. A
 * failure here fails the account; running out of time keeps the rows already read.
 */
async function readRemainingGmailThreads(
  { accounts, rows }: WidgetReadResult<HomeEmailThread>,
  cursors: Map<string, GmailAccountCursor>,
  signal: AbortSignal
) {
  for (;;) {
    const needed = gmailThreadsStillNeeded(rows, cursors, HOME_EMAIL_THREAD_LIMIT)
    if (needed.size === 0) return
    await Promise.all(
      [...needed].map(async ([credentialId, count]) => {
        const cursor = cursors.get(credentialId)
        if (!cursor) return
        try {
          const threads = await cursor.account.withToken((accessToken) =>
            readMoreGmailThreads({ accessToken, signal, cursor, count })
          )
          rows.push(...threads.map((thread) => ({ ...thread, credentialId })))
        } catch (error) {
          cursors.delete(credentialId)
          // The shared read timed out: show what the first pass read rather than failing it.
          if (signal.aborted) return
          const { context, providerId } = cursor.account
          const state = failedState(error, {
            organizationId: context.organizationId,
            credentialId,
            providerId,
          })
          for (const account of accounts)
            if (account.credentialId === credentialId) account.state = state
          for (let index = rows.length - 1; index >= 0; index--)
            if (rows[index].credentialId === credentialId) rows.splice(index, 1)
        }
      })
    )
  }
}

/** The viewer's latest mail across the email accounts they connected. */
export const readOrganizationHomeEmail = defineOrganizationAccountsUseCase({
  operation: organizationHomeOperations.readEmail,
  async execute({ context, principal }): Promise<OrganizationHomeEmail> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    const cursors = new Map<string, GmailAccountCursor>()
    const result = await readViewerAccounts<HomeEmailThread>(
      { context, principal },
      {
        gmail: {
          tools: HOME_READ_TOOL_IDS.gmailThreads,
          read: async (accessToken, account) => {
            const { threads, cursor } = await readGmailThreads({
              accessToken,
              signal,
              count: Math.ceil(HOME_EMAIL_THREAD_LIMIT / account.readableAccounts),
            })
            cursors.set(account.credentialId, { ...cursor, account })
            return threads
          },
        },
        outlook: {
          tools: HOME_READ_TOOL_IDS.outlookMessages,
          read: (accessToken) => readOutlookMessages({ accessToken, signal }),
        },
      }
    )
    await readRemainingGmailThreads(result, cursors, signal)
    const { accounts, rows } = result
    return {
      accounts,
      threads: rows
        .sort((left, right) => compareStrings(right.receivedAt, left.receivedAt))
        .slice(0, HOME_EMAIL_THREAD_LIMIT),
    }
  },
})

/** The day's bounds in the viewer's zone. The next date is taken at noon UTC, clear of any DST edge. */
function dayWindow(date: string, timeZone: string): HomeCalendarWindow {
  const next = new Date(`${date}T12:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return {
    startAt: zonedWallClockToUtc(`${date}T00:00`, timeZone).toISOString(),
    endAt: zonedWallClockToUtc(`${next.toISOString().slice(0, 10)}T00:00`, timeZone).toISOString(),
  }
}

/**
 * Whether a picked calendar failed on its own account: gone (404), no longer shared (403), or an id
 * the provider's URL cannot carry. Reconnecting would fix none of these, so the primary is read.
 * A refused token, rate limit or outage is the account's, and is left to fail the read.
 */
function isPickFailure(error: unknown) {
  if (error instanceof HomeProviderReadError)
    return error.httpStatus === 403 || error.httpStatus === 404
  const aborted =
    error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
  return !aborted && !(error instanceof ManagedOAuthCredentialError)
}

/** Reads the picked calendar, or the primary one when the pick itself fails, never failing the day. */
async function readPickedCalendar(
  calendarId: string | undefined,
  read: (calendarId?: string) => Promise<HomeCalendarEvent[]>
): Promise<HomeCalendarEvent[]> {
  if (calendarId === undefined) return read()
  try {
    return await read(calendarId)
  } catch (error) {
    if (isPickFailure(error)) return read()
    throw error
  }
}

/**
 * One day of the viewer's meetings across the calendar accounts they connected. `calendars` names
 * the calendar picked for an account by its credential; it only chooses among that account's own
 * calendars, and an id naming an account outside the read is never looked at.
 */
export const readOrganizationHomeCalendar = defineOrganizationAccountsUseCase({
  operation: organizationHomeOperations.readCalendar,
  async execute({
    input,
    context,
    principal,
  }: {
    input: {
      organizationId: string
      date: string
      timeZone: string
      calendars?: Record<string, string>
    }
    context: OrganizationMembershipContext
    principal: Principal
  }): Promise<OrganizationHomeCalendar> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    const window = dayWindow(input.date, input.timeZone)
    const pick = ({ credentialId }: ViewerAccountRead) =>
      input.calendars && Object.hasOwn(input.calendars, credentialId)
        ? input.calendars[credentialId]
        : undefined
    const { accounts, rows } = await readViewerAccounts<HomeCalendarEvent>(
      { context, principal },
      {
        'google-calendar': {
          tools: HOME_READ_TOOL_IDS.googleCalendarDay,
          read: (accessToken, account) =>
            readPickedCalendar(pick(account), (calendarId) =>
              readGoogleCalendarDay({ accessToken, signal, window, calendarId })
            ),
        },
        outlook: {
          tools: HOME_READ_TOOL_IDS.outlookCalendarDay,
          read: (accessToken, account) =>
            readPickedCalendar(pick(account), (calendarId) =>
              readOutlookCalendarDay({ accessToken, signal, window, calendarId })
            ),
        },
      }
    )
    return {
      accounts,
      window,
      events: rows
        .sort((left, right) => compareStrings(left.startAt, right.startAt))
        .slice(0, HOME_CALENDAR_EVENT_LIMIT),
    }
  },
})

/** Each connected calendar account's calendars, for Change calendar to offer. */
export const listOrganizationHomeCalendars = defineOrganizationAccountsUseCase({
  operation: organizationHomeOperations.listCalendars,
  async execute({ context, principal }): Promise<OrganizationHomeCalendars> {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
    const { accounts, rows } = await readViewerAccounts<HomeCalendarOption>(
      { context, principal },
      {
        'google-calendar': {
          tools: HOME_READ_TOOL_IDS.googleCalendars,
          read: (accessToken) => listGoogleCalendars({ accessToken, signal }),
        },
        outlook: {
          tools: HOME_READ_TOOL_IDS.outlookCalendars,
          read: (accessToken) => listOutlookCalendars({ accessToken, signal }),
        },
      }
    )
    return { accounts, calendars: rows }
  },
})
