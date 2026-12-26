import { normalizeEmail } from '@sim/utils/string'
import type { CustomSearchSetup } from '@/lib/api/contracts/custom-search-setup'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type {
  ActivityAction,
  CustomSearchSource,
  LiveSearchProvider,
  NativeSearchQuery,
} from '@/lib/api/contracts/mothership-assistant-tools'
import type { NativeService } from '@/lib/knowledge/live/http'
import type { LiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import type { TextMatch } from '@/lib/knowledge/search/text-match'

export interface BuiltInLiveAccount {
  id: string
  provider: LiveSearchProvider
  providerId: string
  displayName: string
  type:
    | 'oauth'
    | 'managed_oauth'
    | 'personal_token'
    | 'service_account'
    | 'managed_mcp'
    | 'admin_source'
  scopes: string[]
  /** The account IDs of the sources this one searches together, its own included. */
  memberAccountIds?: string[]
}

/** A person's own account with a source their organization added itself. */
export interface CustomLiveAccount {
  id: string
  provider: CustomSearchSource
  providerId: string
  /** The source's name and the account, since nothing else names an organization's own source. */
  displayName: string
  type: 'custom_mcp'
  scopes: string[]
  memberAccountIds?: undefined
  customSource: {
    id: string
    name: string
    iconUrl: string | null
    setup: CustomSearchSetup
    setupRevision: number
    /** False when the person has to sign in again. */
    connected: boolean
    /** Changes when the setup or the connection does, which ends older references and cursors. */
    binding: string
  }
}

export type LiveAccount = BuiltInLiveAccount | CustomLiveAccount

/** Whether `accountId` names the account, or a source it now searches together with others. */
export function matchesAccountId(account: LiveAccount, accountId: string): boolean {
  return account.id === accountId || Boolean(account.memberAccountIds?.includes(accountId))
}

type NativeAccessReference = Pick<NativeDocument, 'id' | 'container' | 'kind'>

export interface NativeReadOptions {
  /** Trusted provider destination resolved from the saved connection. */
  origin?: string
  policy: LiveSearchPolicy
  filters?: WorkspaceSearchFilters
  signal: AbortSignal
  verify(
    reference: NativeAccessReference & Pick<NativeDocument, 'accessMetadata'>
  ): Promise<boolean>
}

export interface NativeDocument {
  /** Binds self-hosted document IDs to the credential's current provider tenant and identity. */
  connectionBinding?: string
  /** Server-only references whose content must pass a fresh check before projection. */
  accessDependencies?: readonly NativeAccessReference[]
  /**
   * Server-only permission evidence from the same response as the content. Only a verifier
   * bound to the client that produced it may consume it; it is never projected to callers.
   */
  accessMetadata?: Record<string, unknown>
  /**
   * Identifies one item a provider returns from several collections of the same account, such
   * as a meeting on each attendee's calendar. Only the first verified copy is kept.
   */
  dedupeKey?: string
  /**
   * The account a reference to this document names, when not the account that found it: a source
   * searched together with others names itself, so the reference outlives the others.
   */
  accountId?: string
  id: string
  container?: string
  containerName?: string
  containerUrl?: string
  kind?: string
  revision?: string
  threadId?: string
  title: string
  url: string
  content: string
  eventStartAt?: string
  modifiedAt?: string
  author?: string
  /**
   * The people the source names on the item and what each did, for expertise ranking. Server-only:
   * never projected into a search or read result.
   */
  contributors?: readonly LiveContributor[] | undefined
  /**
   * The provider's metadata says it will refuse this account an export or download of the item.
   * Server-only: never projected into a search or read result.
   */
  downloadBlocked?: true
}

/** What a person did on an item, as its source records it. */
export type LiveContributionRole =
  | 'author'
  | 'assignee'
  | 'reporter'
  | 'editor'
  | 'owner'
  | 'reviewer'
  | 'organizer'
  /** Shared a file someone made elsewhere, such as an upload or attachment, rather than writing it. */
  | 'sharer'

/** One person a source names on an item, by whatever identity the source gives. */
export interface LiveContributor {
  role: LiveContributionRole
  name?: string | undefined
  email?: string | undefined
  /** The source's own ID for the person, such as a Slack user ID or an Atlassian account ID. */
  providerUserId?: string | undefined
  /** The person is the member searching: their own connected account names them. */
  self?: true | undefined
}

/**
 * The contributor a provider's person object names, or nothing when it names no one. Fields are
 * whatever the provider called them; blanks are dropped.
 */
export function liveContributor(
  role: LiveContributionRole,
  person: {
    name?: string | undefined
    email?: string | undefined
    providerUserId?: string | undefined
  }
): LiveContributor[] {
  const name = person.name?.trim()
  const email = person.email?.includes('@') ? normalizeEmail(person.email) : undefined
  const providerUserId = person.providerUserId?.trim()
  if (!name && !email && !providerUserId) return []
  return [
    {
      role,
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
      ...(providerUserId ? { providerUserId } : {}),
    },
  ]
}

export interface NativePage {
  documents: NativeDocument[]
  /** Provider folder references are navigation hints, not readable document identities. */
  folders?: { id: string; name: string }[]
  /** Continues this exact query and account; implies more results exist. */
  nextCursor?: string
  /** More matches exist beyond this page but cannot be continued through it. */
  hasMore?: boolean
  /** Coverage is degraded: a collection failed, a cap applied, or evidence was dropped. */
  partial?: boolean
  message?: string
  /**
   * The account holds nothing the query names, such as its project or collection, so it searched
   * nothing; `message` says why. A query without an account reaches every account of its
   * provider, so the reason is shown once, and only when none of them searched.
   */
  outOfScope?: true
  /**
   * The provider user the member's own connection signs in as, given only to a search that asks
   * for contributors, so a contribution under that user is known to be the member's.
   */
  selfUserId?: string | undefined
}

/** Per-request options shared by every native client method. */
export interface NativeRequestOptions {
  /** Sends the request to a sibling host of the client's provider origin. */
  service?: NativeService
  /** Cancels this request alongside the client's own signal. */
  signal?: AbortSignal
  /** Milliseconds to wait for the response headers and each body chunk; defaults to ten seconds. */
  timeoutMs?: number
}

export interface NativeClient {
  /**
   * Charges one request to the budget, as sending a request would, throwing when the budget is
   * spent. Clients without a budget omit it.
   */
  charge?(): void
  /** Requests the budget can still charge; clients without a budget omit it. */
  remaining?(): number
  json(
    path: string,
    options?: NativeRequestOptions & {
      query?: Record<string, string | string[]>
      body?: unknown
      /** Reuse this client's earlier response to the same GET instead of requesting it again. */
      memo?: boolean
      /**
       * Send without charging the request budget: the caller {@link NativeClient.charge}s it once
       * its answer is used and discards it otherwise, and bounds how many it sends.
       */
      uncharged?: boolean
    }
  ): Promise<unknown>
  text(
    path: string,
    query?: Record<string, string>,
    options?: NativeRequestOptions
  ): Promise<string>
  bytes(
    path: string,
    query?: Record<string, string>,
    options?: NativeRequestOptions
  ): Promise<Buffer>
}

export interface NativeSearchInput {
  filters?: WorkspaceSearchFilters
  policy?: LiveSearchPolicy
  query: string
  native?: NativeSearchQuery
  limit: number
  scopes: readonly string[]
  /** How a plain query's words must match; providers without full-text search ignore it. */
  textMatch?: TextMatch
  /**
   * Limits results to items this person took part in: `me` for the connected account's own user,
   * or another person's lowercase email. Only providers that filter by person receive it.
   */
  involving?: string
  /**
   * Cancels this search's provider requests alongside the client's own signal. Honored by the
   * providers that run the any-term fallback, so its budget stops the request itself.
   */
  signal?: AbortSignal
  /** Asks for who worked on each item, which some providers fetch only on request. */
  contributors?: boolean | undefined
  /**
   * The searched connection's stable ID, never its credential. Keys hints a provider checks
   * against a fresh answer before using, such as the calendars Calendar listed recently.
   */
  accountId?: string
}

/**
 * One account's activity request. `end` is inclusive so a continuation can resume at the instant
 * an earlier page stopped; the caller drops entries it already returned at that instant.
 */
export interface NativeActivityInput {
  start: string
  end: string
  /**
   * The requested window's exclusive end, fixed across pages. An item counted once per window,
   * such as a page at the member's latest edit, is chosen within it so a later page whose `end`
   * is earlier never picks an older moment of the same item.
   */
  windowEnd: string
  /**
   * Keys (`activityEntryKey`) of the entries at exactly `end` that an earlier page returned;
   * the merge drops them, so a provider may pass over them before doing work for them.
   */
  seen?: readonly string[]
  /** Raw provider items one stream reads per call. */
  limit: number
  scopes: readonly string[]
  policy?: LiveSearchPolicy
  signal?: AbortSignal
}

/** One thing the connected person did, at the time of the provider order the stream reads in. */
export interface NativeActivityEvent {
  document: NativeDocument
  /** The instant this entry sorts by: never earlier than its stream's `scannedTo` when more remain. */
  at: string
  action: ActivityAction
  collaborators: string[]
}

/**
 * One provider listing read newest first. Every unread item of the stream sorts at or before
 * `scannedTo`, so the events at or after it are complete for this stream.
 */
export interface NativeActivityStream {
  events: NativeActivityEvent[]
  /** Older items remain in the window; requires `scannedTo`. */
  more: boolean
  /** The sort instant of the oldest item read, including items that produced no event. */
  scannedTo?: string
}

export interface NativeActivityPage {
  streams: NativeActivityStream[]
  partial?: boolean
  message?: string
}
