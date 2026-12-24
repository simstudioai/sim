import type { AssistantSourceSyncState } from '@sim/db/schema'
import { NO_TENANT_SEGMENT } from '@/lib/knowledge/access/tokens'
import { TOPOLOGY_ONLY_PROVIDERS } from '@/lib/mothership/generated/memory-sources'

export const SOURCE_PROVIDER_KEYS = [
  'slack',
  'google-drive',
  'confluence',
  'jira',
  'linear',
  'github',
] as const
export type SourceProviderKey = (typeof SOURCE_PROVIDER_KEYS)[number]

/** The tenant of providers whose ids are unique everywhere. */
export const GLOBAL_TENANT = NO_TENANT_SEGMENT

export interface SourceRef {
  type: string
  externalId: string
}

/**
 * A place (channel, project, folder) or a document in one, as a listing reports it. It holds only
 * what is the same for everyone who can see the item, never how the listing account relates to it.
 */
export interface SourceNode extends SourceRef {
  tenant: string
  parent?: SourceRef
  name: string
  meta?: Record<string, string>
  /** Changes whenever the item does. */
  version: string
  document: boolean
}

/** One page still to list: the provider's own start when it names nothing. */
type SourceTask = AssistantSourceSyncState['tasks'][number]

export interface SourceListing {
  nodes: SourceNode[]
  /** Further pages, and the listings inside the places found. */
  tasks?: SourceTask[]
  /** The provider left results out, so nothing may be concluded from what is missing. */
  partial?: boolean
}

/** The text of one document, read whole. */
export interface SourceDocument {
  /** The document as its provider identifies it now; a moved one comes back under its new id. */
  node: SourceNode
  content: string
  url?: string
  /** When it last changed. A recently changed document is sent as still open. */
  activeAt: Date
}

/**
 * Calls one read tool with the account's token, within the provider's budgets. The tenant, whose
 * budget it spends, is the account's own unless given.
 */
type SourceCall = (
  toolId: string,
  params: Record<string, unknown>,
  tenant?: string
) => Promise<Record<string, unknown>>

/** One account's connection to its provider, for as long as a worker uses it. */
export interface SourceSession {
  accessToken: string
  /** The provider tenant the account was connected in, or {@link GLOBAL_TENANT}. */
  tenant: string
  call: SourceCall
}

export interface SourceBudget {
  /** Whose allowance a call spends: every customer's, the tenant's, or the account's. */
  scope: 'app' | 'tenant' | 'account'
  name: string
  requestsPerMinute: number
  /**
   * For every customer's allowance, how the provider names it when a call goes over it. Being every
   * customer's, it is held back only by a refusal that names it, never by one for another limit.
   */
  overLimit?: RegExp
}

/** The document a read tool returned, at a version. Without a tenant, it is in the account's own. */
export type SourceToolRead = Omit<SourceNode, 'name' | 'tenant'> & {
  name?: string
  tenant?: string
}

export interface SourceProvider {
  key: SourceProviderKey
  name: string
  /** The kind of connected account that acts as the person, by its credential's provider id. */
  credentialProviderId: string
  /**
   * Whether the source's documents are kept, read once for everyone who can open them and their
   * text given to the assistant, or only its places: who can see them, and what they are called
   * and for, its items being read when someone asks. Nothing that keeps documents runs for a
   * topology source, and one in `TOPOLOGY_ONLY_PROVIDERS` keeps none even as `content`.
   */
  storage: 'content' | 'topology'
  /** Scopes a connection needs before the crawler can use it. */
  requiredScopes?: readonly string[]
  /** Every tool the provider may call. Any other is refused. */
  tools: readonly string[]
  /** What each call spends. */
  budgets: readonly SourceBudget[]
  /** Lists the places an account can see, and its documents where each has access of its own. */
  list(session: SourceSession, task: SourceTask): Promise<SourceListing>
  /** How the provider's tools word that an item is not there, where they give no status. */
  goneMessage?: RegExp
  /**
   * Whether a tenant a read names is one the account reaches itself, where a read tool can name one
   * it does not, and so would vouch for a place the account cannot see.
   */
  ownsTenant?(session: SourceSession, tenant: string): Promise<boolean>
  /** The kinds of document it has, where it keeps them. */
  documents?: readonly string[]
  /**
   * Lists a place's documents changed since a time, a page at a time from the listing's start. A
   * provider has this when everyone who can see a place can open what is in it, so its documents
   * carry the place's access and not their own.
   */
  discover?(
    session: SourceSession,
    place: SourceRef & { tenant: string },
    page: { since: Date; startedAt: Date; cursor?: string }
  ): Promise<{ nodes: SourceNode[]; cursor?: string }>
  /**
   * Whether `discover` counts its window back from when each page is asked for, as Jira's relative
   * dates do, so the window of a listing taken up again later has moved on.
   */
  relativeWindow?: true
  /**
   * The longest a settled document goes without being read again; it is read at a random point
   * between half and all of it. It may have been restricted, moved or deleted in a way no listing
   * shows, or the memory may have lost its copy, and only a read puts either right.
   */
  rereadMs?: number
  /** Reads a document, or null when it may not be kept or no longer says anything. */
  read?(
    session: SourceSession,
    document: SourceRef & { tenant: string }
  ): Promise<SourceDocument | null>
  /** The read tools that show an item, and how to tell which item it was. */
  reads?: Record<
    string,
    (params: Record<string, unknown>, output: Record<string, unknown>) => SourceToolRead | null
  >
}

/** A source whose documents are kept, with what that takes. */
export type DocumentSource = SourceProvider &
  Required<Pick<SourceProvider, 'documents' | 'read' | 'reads'>>

/**
 * Whether a source keeps documents. A topology source never does, whatever else it defines, nor one
 * the memory keeps only the places of, which it would refuse.
 */
export function keepsDocuments(provider: SourceProvider): provider is DocumentSource {
  return (
    provider.storage === 'content' &&
    !TOPOLOGY_ONLY_PROVIDERS.some((key) => key === provider.key) &&
    provider.documents !== undefined &&
    provider.read !== undefined &&
    provider.reads !== undefined
  )
}

/** Whether a provider's connections spend allowances they share, as one workspace's or the app's. */
export const sharesAllowance = ({ budgets }: SourceProvider) =>
  budgets.some(({ scope }) => scope !== 'account')

/** Whether a source's documents take their place's access, found by listing the place. */
export function inheritsAccess(
  provider: SourceProvider
): provider is DocumentSource & Required<Pick<SourceProvider, 'discover'>> {
  return keepsDocuments(provider) && provider.discover !== undefined
}

type SourceFailure = 'gone' | 'rate_limited' | 'unauthorized' | 'failed'

/** A provider call that did not answer, and what that says about the account or the item. */
export class SourceCallError extends Error {
  readonly retryAfterMs?: number
  /** The provider's HTTP status, where it answered with one. */
  readonly status?: number
  /** Which of its limits the provider said a call went over, where it said. */
  readonly rateLimitReason?: string

  constructor(
    readonly kind: SourceFailure,
    message: string,
    {
      retryAfterMs,
      status,
      rateLimitReason,
    }: { retryAfterMs?: number; status?: number; rateLimitReason?: string } = {}
  ) {
    super(message)
    this.name = 'SourceCallError'
    this.retryAfterMs = retryAfterMs
    this.status = status
    this.rateLimitReason = rateLimitReason
  }

  /**
   * Whether the provider refused the request for this item, as a 400 does. An outage, a timeout or a
   * connection to authorize again says nothing of the item, and passes.
   */
  get isRefusal(): boolean {
    return this.kind === 'failed' && this.status !== undefined && this.status < 500
  }
}
