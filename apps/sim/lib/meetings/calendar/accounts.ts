import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { requireAssistantToolAccess } from '@/lib/assistant-actions/catalog'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import {
  ManagedOAuthCredentialError,
  type ManagedOAuthCredentialErrorCode,
  recordManagedTokenRejected,
  rejectManagedOAuthToken,
  resolveManagedOAuthToken,
} from '@/lib/credentials/managed-oauth'
import { getOwnOrganizationManagedOAuthCredentials } from '@/lib/credentials/organization-managed'
import type { MeetingActor } from '@/lib/meetings/access'
import { googleCalendar } from '@/lib/meetings/calendar/google'
import { CalendarAccessError } from '@/lib/meetings/calendar/http'
import { microsoftCalendar } from '@/lib/meetings/calendar/microsoft'
import type {
  CalendarEvent,
  CalendarProvider,
  CalendarSource,
  CalendarWindow,
} from '@/lib/meetings/calendar/source'

const logger = createLogger('MeetingCalendar')

/** The connections people make on the Integrations page that can read a calendar. */
const CALENDARS: Record<
  CalendarProvider,
  {
    providerId: string
    /** The tool that does the same, which an administrator may have turned off. */
    toolId: string
    open: (accessToken: string) => CalendarSource
  }
> = {
  google: {
    providerId: 'google-calendar',
    toolId: 'google_calendar_list_v2',
    open: googleCalendar,
  },
  microsoft: {
    providerId: 'outlook',
    toolId: 'outlook_calendar_list_events',
    open: microsoftCalendar,
  },
}
const PROVIDERS = Object.keys(CALENDARS) as CalendarProvider[]

const NEEDS_RECONNECTING: ReadonlySet<ManagedOAuthCredentialErrorCode> = new Set([
  'MANAGED_CREDENTIAL_NEEDS_REAUTH',
  'MANAGED_CREDENTIAL_REVOKED',
  'MANAGED_CREDENTIAL_INSUFFICIENT_SCOPE',
])

interface CalendarAccount {
  credentialId: string
  provider: CalendarProvider
  name: string
  needsReconnecting: boolean
}

/** What came of reading one connected calendar. */
export interface CalendarReading {
  provider: CalendarProvider
  /** The connected account's name, usually its email address. */
  account: string
  status: 'read' | 'reconnect' | 'unavailable'
  events: CalendarEvent[]
}

/** Whether the organization lets its members read this calendar through their own account. */
async function isAllowed(actor: MeetingActor, provider: CalendarProvider): Promise<boolean> {
  const { providerId, toolId } = CALENDARS[provider]
  try {
    /** The person reading their own calendar. */
    await requireAssistantToolAccess({ ...actor, grants: true }, providerId, toolId)
    return true
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'forbidden') return false
    throw error
  }
}

/** The person's own connected accounts, where the organization has them and allows the provider. */
async function listAccounts(
  actor: MeetingActor,
  providers: CalendarProvider[]
): Promise<CalendarAccount[]> {
  const { organizationId, userId } = actor
  const scope = { kind: 'organization', organizationId } as const
  if (!(await isScopedCredentialGroupsAvailable(scope))) return []
  const accounts = await getOwnOrganizationManagedOAuthCredentials({
    organizationId,
    userId,
    includeExpired: true,
  })
  /** Only a connected calendar is about to be read, so only then is an admin using an exemption. */
  const connected = providers.filter((provider) =>
    accounts.some(({ providerId }) => providerId === CALENDARS[provider].providerId)
  )
  const allowed = await Promise.all(
    connected.map(async (provider) => ((await isAllowed(actor, provider)) ? [provider] : []))
  )
  return allowed.flat().flatMap((provider) =>
    accounts
      .filter(({ providerId }) => providerId === CALENDARS[provider].providerId)
      .map(({ id, displayName, needsReauth }) => ({
        credentialId: id,
        provider,
        name: displayName,
        needsReconnecting: needsReauth,
      }))
  )
}

/** A token the provider refuses may only have been replaced early, so it is renewed once. */
async function readEvents(
  { organizationId, userId }: MeetingActor,
  { credentialId, provider }: CalendarAccount,
  window: CalendarWindow
): Promise<CalendarEvent[]> {
  const { providerId, open } = CALENDARS[provider]
  const connection = {
    credentialId,
    organizationId,
    expectedProviderId: providerId,
    requiredScopes: [],
  }
  const { accessToken } = await resolveManagedOAuthToken(connection)
  try {
    return await open(accessToken).listEvents(window)
  } catch (error) {
    if (!(error instanceof CalendarAccessError && error.tokenRejected)) throw error
    if (await rejectManagedOAuthToken({ ...connection, rejectedAccessToken: accessToken })) {
      recordManagedTokenRejected({
        credentialId,
        organizationId,
        providerId,
        actor: { actorId: userId },
      })
      throw error
    }
    const renewed = await resolveManagedOAuthToken(connection)
    return open(renewed.accessToken).listEvents(window)
  }
}

async function readAccount(
  actor: MeetingActor,
  account: CalendarAccount,
  window: CalendarWindow
): Promise<CalendarReading> {
  const reading = { provider: account.provider, account: account.name, events: [] }
  if (account.needsReconnecting) return { ...reading, status: 'reconnect' }
  try {
    return { ...reading, status: 'read', events: await readEvents(actor, account, window) }
  } catch (error) {
    const refused =
      error instanceof CalendarAccessError ||
      (error instanceof ManagedOAuthCredentialError && NEEDS_RECONNECTING.has(error.code))
    logger.warn('Could not read a calendar', {
      provider: account.provider,
      refused,
      error: getErrorMessage(error),
    })
    return { ...reading, status: refused ? 'reconnect' : 'unavailable' }
  }
}

/** Reads each calendar the person has connected. One that fails does not hide the others. */
export async function readCalendars(
  actor: MeetingActor,
  window: CalendarWindow,
  providers = PROVIDERS
): Promise<CalendarReading[]> {
  const accounts = await listAccounts(actor, providers)
  return Promise.all(accounts.map((account) => readAccount(actor, account, window)))
}
