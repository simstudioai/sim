import { interruptibleSleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import {
  keepPreviousData,
  type QueryClient,
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  type ConnectorData,
  type ConnectorDetailData,
  type ConnectorDocumentsData,
  createKnowledgeConnectorContract,
  deleteKnowledgeConnectorContract,
  getKnowledgeConnectorContract,
  listKnowledgeConnectorDocumentsContract,
  listKnowledgeConnectorsContract,
  listSearchSourcesContract,
  patchKnowledgeConnectorDocumentsContract,
  restoreKnowledgeConnectorContract,
  startKnowledgeConnectorMemberEnrollmentContract,
  type StartKnowledgeConnectorMemberEnrollmentData,
  triggerKnowledgeConnectorSyncContract,
  type UpdateConnectorAccessBody,
  updateKnowledgeConnectorAccessContract,
  updateKnowledgeConnectorContract,
} from '@/lib/api/contracts/knowledge'
import type {
  CreateConnectorBody,
  UpdateConnectorBody,
} from '@/lib/api/contracts/knowledge/connectors'
import {
  type ConnectorDocumentsQuery,
  createConnectorBodySchema,
  type PrepareSearchSourceBody,
  prepareSearchSourceContract,
  readSearchIndexContract,
  type SearchConnectionOAuthQuery,
  type SearchSourcePage,
  updateConnectorBodySchema,
} from '@/lib/api/contracts/knowledge/connectors'
import {
  readSourceDiscoveryContract,
  type SourceDiscoveryStatus,
  startSourceDiscoveryContract,
} from '@/lib/api/contracts/knowledge/source-discovery'
import {
  type ResourceScope,
  resourceScopeFields,
  resourceScopeFromOwner,
  resourceScopeKey,
} from '@/lib/core/resource-scope'
import { connectCredentialGroupInPopup } from '@/lib/credential-groups/oauth-popup'
import { isDesktopApp } from '@/lib/desktop'
import { connectDesktopSource } from '@/lib/desktop/source-connect'
import { MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE } from '@/lib/knowledge/constants'
import { getGitLabUploadSizeError } from '@/connectors/gitlab/permission-config/request-size'
import { credentialGroupKeys } from '@/hooks/queries/utils/credential-group-queries'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { organizationAccountsKeys } from '@/hooks/queries/utils/organization-accounts-keys'
import { searchIntegrationKeys } from '@/hooks/queries/utils/search-integration-keys'
import { searchSourceKeys } from '@/hooks/queries/utils/search-source-keys'
import { useConnectionAttempts } from '@/hooks/use-connection-attempts'

export type { ConnectorData, ConnectorDetailData }

const CONNECTOR_LIST_STALE_TIME = 30 * 1000
const CONNECTOR_DETAIL_STALE_TIME = 30 * 1000
const CONNECTOR_DOCUMENT_LIST_STALE_TIME = 30 * 1000

/**
 * A knowledge base has exactly one list of live connectors, so `lists` is both the
 * prefix and the query's own key — there is no per-parameter leaf below it. Its
 * disconnected, still-restorable connectors are a separate list.
 */
export const connectorKeys = {
  all: (knowledgeBaseId?: string) =>
    [...knowledgeKeys.detail(knowledgeBaseId), 'connectors'] as const,
  lists: (knowledgeBaseId?: string) => [...connectorKeys.all(knowledgeBaseId), 'list'] as const,
  restorable: (knowledgeBaseId?: string) =>
    [...connectorKeys.all(knowledgeBaseId), 'restorable'] as const,
  details: (knowledgeBaseId?: string) => [...connectorKeys.all(knowledgeBaseId), 'detail'] as const,
  detail: (knowledgeBaseId?: string, connectorId?: string) =>
    [...connectorKeys.details(knowledgeBaseId), connectorId ?? ''] as const,
}

async function fetchConnectors(
  knowledgeBaseId: string,
  state: 'live' | 'restorable',
  signal?: AbortSignal
): Promise<ConnectorData[]> {
  const result = await requestJson(listKnowledgeConnectorsContract, {
    params: { id: knowledgeBaseId },
    query: { state },
    signal,
  })

  return result.data
}

async function fetchConnectorDetail(
  knowledgeBaseId: string,
  connectorId: string,
  signal?: AbortSignal
): Promise<ConnectorDetailData> {
  const result = await requestJson(getKnowledgeConnectorContract, {
    params: { id: knowledgeBaseId, connectorId },
    signal,
  })

  return result.data
}

const CONNECTOR_SYNC_POLL_INTERVAL_MS = 3000

/**
 * Whether a sync is queued or running for this connector.
 *
 * Reads server state only. The server writes `pending` the moment a sync is
 * queued and `syncing` once a worker takes the lock, so there is no window to
 * infer and no clock to compare against — an earlier version guessed from
 * `createdAt`, which was wrong under queue backlog and under client clock skew.
 */
export function isConnectorSyncingOrPending(connector: {
  status: ConnectorData['status']
  memberSyncStatus?: ConnectorData['memberSyncStatus']
}): boolean {
  return (
    connector.status === 'pending' ||
    connector.status === 'syncing' ||
    connector.memberSyncStatus === 'pending' ||
    connector.memberSyncStatus === 'running'
  )
}

export function useConnectorList(knowledgeBaseId?: string) {
  return useQuery({
    queryKey: connectorKeys.lists(knowledgeBaseId),
    queryFn: ({ signal }) => fetchConnectors(knowledgeBaseId as string, 'live', signal),
    enabled: Boolean(knowledgeBaseId),
    staleTime: CONNECTOR_LIST_STALE_TIME,
    // rq-lint-allow: the scheduler reclaims a sync whose lease went stale (CONNECTOR_SYNC_STALE_LOCK_TTL_MS)
    refetchInterval: (query) => {
      const connectors = query.state.data
      if (!connectors?.length) return false
      return connectors.some(isConnectorSyncingOrPending) ? CONNECTOR_SYNC_POLL_INTERVAL_MS : false
    },
  })
}

/** Disconnected connectors whose hidden documents can still be restored. */
export function useRestorableConnectorList(knowledgeBaseId?: string) {
  return useQuery({
    queryKey: connectorKeys.restorable(knowledgeBaseId),
    queryFn: ({ signal }) => fetchConnectors(knowledgeBaseId as string, 'restorable', signal),
    enabled: Boolean(knowledgeBaseId),
    staleTime: CONNECTOR_LIST_STALE_TIME,
  })
}

export function useConnectorDetail(knowledgeBaseId?: string, connectorId?: string) {
  return useQuery({
    queryKey: connectorKeys.detail(knowledgeBaseId, connectorId),
    queryFn: ({ signal }) =>
      fetchConnectorDetail(knowledgeBaseId as string, connectorId as string, signal),
    enabled: Boolean(knowledgeBaseId && connectorId),
    staleTime: CONNECTOR_DETAIL_STALE_TIME,
    placeholderData: keepPreviousData,
    /**
     * The sync history this query carries is the thing a user watches during a
     * sync, so it tracks the list's cadence instead of going stale behind an
     * animating spinner.
     */
    // rq-lint-allow: the scheduler reclaims a sync whose lease went stale (CONNECTOR_SYNC_STALE_LOCK_TTL_MS)
    refetchInterval: (query) => {
      const connector = query.state.data
      if (!connector) return false
      return isConnectorSyncingOrPending(connector) ? CONNECTOR_SYNC_POLL_INTERVAL_MS : false
    },
  })
}

/**
 * Writes the status into both caches that render it.
 *
 * The detail query drives its own sync poll off its own copy of `status`, so
 * patching only the list would leave an already-expanded card reading `active`,
 * never starting that poll, and showing stale sync history behind the list's
 * spinner.
 */
type ConnectorStatusPatch = Pick<ConnectorData, 'status'> | Pick<ConnectorData, 'memberSyncStatus'>

function getCachedConnector(
  queryClient: QueryClient,
  knowledgeBaseId: string,
  connectorId: string
): ConnectorData | undefined {
  const listed = queryClient
    .getQueryData<ConnectorData[]>(connectorKeys.lists(knowledgeBaseId))
    ?.find(
      (connector) => connector.id === connectorId && connector.knowledgeBaseId === knowledgeBaseId
    )
  if (listed) return listed
  const detail = queryClient.getQueryData<ConnectorDetailData>(
    connectorKeys.detail(knowledgeBaseId, connectorId)
  )
  return detail?.id === connectorId && detail.knowledgeBaseId === knowledgeBaseId
    ? detail
    : undefined
}

function setCachedConnectorStatus(
  queryClient: QueryClient,
  knowledgeBaseId: string,
  connectorId: string,
  patch: ConnectorStatusPatch
) {
  queryClient.setQueryData<ConnectorData[]>(connectorKeys.lists(knowledgeBaseId), (connectors) =>
    connectors?.map((connector) =>
      connector.id === connectorId && connector.knowledgeBaseId === knowledgeBaseId
        ? { ...connector, ...patch }
        : connector
    )
  )
  queryClient.setQueryData<ConnectorDetailData>(
    connectorKeys.detail(knowledgeBaseId, connectorId),
    (detail) =>
      detail?.id === connectorId && detail.knowledgeBaseId === knowledgeBaseId
        ? { ...detail, ...patch }
        : detail
  )
}

/**
 * Applies an optimistic status to one connector and returns the status it had,
 * which is all `onError` needs to undo it — the mutation variables already
 * carry the ids.
 *
 * The pause and resume mutations share this write instead of each keeping a
 * local `Set` of in-flight ids alongside it — that duplicated the server's own
 * state and could not survive a remount.
 *
 * Deliberately not a snapshot of the whole array: two connectors can be in
 * flight at once, and restoring a whole-list snapshot would roll the other
 * one's optimistic write back along with this one's — or resurrect a status it
 * had already moved past.
 */
function optimisticallySetConnectorStatus(
  queryClient: QueryClient,
  knowledgeBaseId: string,
  connectorId: string,
  status: ConnectorData['status']
) {
  const previousStatus = getCachedConnector(queryClient, knowledgeBaseId, connectorId)?.status

  setCachedConnectorStatus(queryClient, knowledgeBaseId, connectorId, { status })

  return previousStatus
}

/**
 * The optimistic "queued" write for a sync trigger, on whichever engine the
 * connector runs: a members connector queues a member run, so its content
 * status must not flip. Returns what to restore if the trigger is refused.
 */
function optimisticallyQueueSync(
  queryClient: QueryClient,
  knowledgeBaseId: string,
  connectorId: string
): ConnectorStatusPatch | undefined {
  const cached = getCachedConnector(queryClient, knowledgeBaseId, connectorId)
  if (!cached) return undefined
  if (cached.accessMode === 'members') {
    setCachedConnectorStatus(queryClient, knowledgeBaseId, connectorId, {
      memberSyncStatus: 'pending',
    })
    return { memberSyncStatus: cached.memberSyncStatus }
  }
  setCachedConnectorStatus(queryClient, knowledgeBaseId, connectorId, { status: 'pending' })
  return { status: cached.status }
}

export interface DiscoveryWait {
  organizationId: string
  discoveryId: string
  controller: AbortController
}

/** Subscribe to the progress of the current save without starting a second polling loop. */
export function useDiscoveryProgress({ organizationId, discoveryId }: DiscoveryWait) {
  return useQuery<SourceDiscoveryStatus>({
    queryKey: searchSourceKeys.discovery(organizationId, discoveryId),
    queryFn: skipToken,
    staleTime: Number.POSITIVE_INFINITY,
  }).data
}

interface DiscoveryOptions {
  organizationId?: string
  onDiscovery?: (progress: DiscoveryWait | null) => void
}

/** Keep the CSVs on the client until group discovery finishes. */
async function discoverGroup(
  client: QueryClient,
  payload: UpdateConnectorBody,
  options: DiscoveryOptions,
  sourceId?: string,
  sourceConfig = payload.sourceConfig
) {
  const { organizationId, onDiscovery } = options
  const { permissionConfig } = payload
  if (permissionConfig?.mode === 'csv') {
    const uploadError = getGitLabUploadSizeError(
      organizationId && sourceConfig?.scope === 'group'
        ? { ...payload, permissionConfig: { ...permissionConfig, discoveryId: generateId() } }
        : payload
    )
    if (uploadError) throw new Error(uploadError)
  }
  if (!organizationId || permissionConfig?.provider !== 'gitlab' || sourceConfig?.scope !== 'group')
    return
  const { host, group, includeSubgroups } = sourceConfig
  if (typeof host !== 'string' || typeof group !== 'string')
    throw new Error('Enter a GitLab host and group.')
  const started = await requestJson(startSourceDiscoveryContract, {
    body: {
      organizationId,
      sourceId,
      expectedRevision: permissionConfig.expectedRevision,
      setup: {
        mode: permissionConfig.mode,
        apiKey: payload.apiKey,
        sourceConfig: {
          host,
          group,
          includeSubgroups: includeSubgroups === 'true' ? 'true' : 'false',
        },
      },
    },
  })
  const { discoveryId } = started.data
  if (!discoveryId) throw new Error('Could not start GitLab discovery.')
  const controller = new AbortController()
  const queryKey = searchSourceKeys.discovery(organizationId, discoveryId)
  let status = started.data
  client.setQueryData(queryKey, status)
  const waiting = AbortSignal.any([controller.signal, AbortSignal.timeout(7200_000)])
  const stop = () => void client.cancelQueries({ queryKey, exact: true })
  waiting.addEventListener('abort', stop)
  try {
    onDiscovery?.({ organizationId, discoveryId, controller })
    while (status.status === 'pending') {
      await interruptibleSleep(5000, waiting)
      waiting.throwIfAborted()
      status = await client.fetchQuery({
        queryKey,
        staleTime: 0,
        queryFn: async ({ signal }) => {
          const result = await requestJson(readSourceDiscoveryContract, {
            query: { organizationId, discoveryId },
            signal,
          })
          return result.data
        },
        retry: (attempt, error) =>
          !waiting.aborted &&
          attempt < 3 &&
          (!isApiClientError(error) || error.status >= 500 || error.status === 429),
      })
    }
    waiting.throwIfAborted()
    if (status.status !== 'ready')
      throw new Error(status.error ?? 'GitLab discovery failed. Try again.')
    permissionConfig.discoveryId = discoveryId
  } catch (error) {
    if (waiting.aborted && !controller.signal.aborted)
      throw new Error('GitLab discovery timed out. Try again.')
    controller.signal.throwIfAborted()
    throw error
  } finally {
    waiting.removeEventListener('abort', stop)
    onDiscovery?.(null)
  }
}

export type CreateConnectorParams = CreateConnectorBody &
  DiscoveryOptions & { knowledgeBaseId: string }

async function createConnector(
  client: QueryClient,
  { knowledgeBaseId, organizationId, onDiscovery, ...body }: CreateConnectorParams
): Promise<ConnectorData> {
  const payload = createConnectorBodySchema.parse(body)
  await discoverGroup(client, payload, { organizationId, onDiscovery })
  const result = await requestJson(createKnowledgeConnectorContract, {
    params: { id: knowledgeBaseId },
    body: payload,
  })

  return result.data
}

function invalidateConnectorAccounts(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: credentialGroupKeys.workspaces() }),
    queryClient.invalidateQueries({ queryKey: credentialGroupKeys.details() }),
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.details() }),
  ])
}

export function useCreateConnector() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (params: CreateConnectorParams) => createConnector(queryClient, params),
    /**
     * Only the connector list gains a row — a new connector has no documents
     * yet, so the base's own totals do not move here. They move when the first
     * sync lands, which `base.tsx` picks up on the syncing-to-idle transition.
     */
    onSettled: (_data, _error, { knowledgeBaseId }) => {
      queryClient.invalidateQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
      void invalidateConnectorAccounts(queryClient)
    },
  })
}

interface UpdateConnectorParams extends DiscoveryOptions {
  discoveryConfig?: UpdateConnectorBody['sourceConfig']
  knowledgeBaseId: string
  connectorId: string
  updates: UpdateConnectorBody
}

async function updateConnector(
  client: QueryClient,
  {
    knowledgeBaseId,
    connectorId,
    updates,
    organizationId,
    onDiscovery,
    discoveryConfig,
  }: UpdateConnectorParams
): Promise<ConnectorData> {
  const payload = updateConnectorBodySchema.parse(updates)
  await discoverGroup(
    client,
    payload,
    { organizationId, onDiscovery },
    connectorId,
    discoveryConfig
  )
  const result = await requestJson(updateKnowledgeConnectorContract, {
    params: { id: knowledgeBaseId, connectorId },
    body: payload,
  })

  return result.data
}

export function useUpdateConnector() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (params: UpdateConnectorParams) => updateConnector(queryClient, params),
    onMutate: async ({ knowledgeBaseId, connectorId, updates }) => {
      if (!updates.status) return undefined
      await queryClient.cancelQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      return optimisticallySetConnectorStatus(
        queryClient,
        knowledgeBaseId,
        connectorId,
        updates.status
      )
    },
    onError: (_error, { knowledgeBaseId, connectorId }, previousStatus) => {
      if (previousStatus) {
        setCachedConnectorStatus(queryClient, knowledgeBaseId, connectorId, {
          status: previousStatus,
        })
      }
    },
    onSettled: (_data, _error, { knowledgeBaseId, updates }) => {
      queryClient.invalidateQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
      if (updates.permissionConfig || updates.apiKey !== undefined) {
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentLists(knowledgeBaseId) })
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentDetails(knowledgeBaseId) })
        queryClient.invalidateQueries({
          queryKey: knowledgeKeys.detail(knowledgeBaseId),
          exact: true,
        })
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.countedLists() })
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() })
      }
    },
  })
}

interface UpdateConnectorAccessParams {
  knowledgeBaseId: string
  connectorId: string
  access: UpdateConnectorAccessBody
}

async function updateConnectorAccess({
  knowledgeBaseId,
  connectorId,
  access,
}: UpdateConnectorAccessParams): Promise<ConnectorData> {
  const result = await requestJson(updateKnowledgeConnectorAccessContract, {
    params: { id: knowledgeBaseId, connectorId },
    body: access,
  })

  return result.data
}

interface StartConnectorMemberEnrollmentParams extends SearchConnectionOAuthQuery {
  knowledgeBaseId: string
  connectorId: string
  signal?: AbortSignal
}

async function startConnectorMemberEnrollment({
  knowledgeBaseId,
  connectorId,
  oauthCompletionId,
  signal,
}: StartConnectorMemberEnrollmentParams): Promise<StartKnowledgeConnectorMemberEnrollmentData> {
  const response = await requestJson(startKnowledgeConnectorMemberEnrollmentContract, {
    params: { id: knowledgeBaseId, connectorId },
    query: { oauthCompletionId },
    signal,
  })
  return response.data
}

const searchIndexKeys = {
  all: ['search-index'] as const,
  details: () => [...searchIndexKeys.all, 'detail'] as const,
  detail: (scope: ResourceScope) =>
    [...searchIndexKeys.details(), resourceScopeKey(scope)] as const,
}

export function useSearchIndex(scope: ResourceScope, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: searchIndexKeys.detail(scope),
    queryFn: async ({ signal }) =>
      (await requestJson(readSearchIndexContract, { query: resourceScopeFields(scope), signal }))
        .data,
    enabled: options?.enabled ?? true,
    staleTime: CONNECTOR_LIST_STALE_TIME,
  })
}

export function useSearchSources(
  owner?: string | ResourceScope,
  options?: {
    enabled?: boolean
    search?: string
    connectorType?: string
    excludeConnectorType?: string
  }
) {
  const scope =
    typeof owner === 'string'
      ? owner
        ? { kind: 'workspace' as const, workspaceId: owner }
        : undefined
      : owner
  const enabled = Boolean(scope) && (options?.enabled ?? true)
  const filters = {
    search: options?.search?.trim().toLowerCase() ?? '',
    ...(options?.connectorType?.trim() ? { connectorType: options.connectorType.trim() } : {}),
    ...(options?.excludeConnectorType?.trim()
      ? { excludeConnectorType: options.excludeConnectorType.trim() }
      : {}),
  }
  return useInfiniteQuery({
    queryKey: searchSourceKeys.pages(scope, filters),
    initialPageParam: null as string | null,
    getNextPageParam: (page: SearchSourcePage) => page.nextCursor,
    select: (data) => data.pages.flatMap((page) => page.sources),
    queryFn: async ({ signal, pageParam }): Promise<SearchSourcePage> =>
      (
        await requestJson(listSearchSourcesContract, {
          query: {
            ...(scope ? resourceScopeFields(scope) : {}),
            ...filters,
            ...(pageParam ? { cursor: pageParam } : {}),
          },
          signal,
        })
      ).data,
    enabled,
    staleTime: CONNECTOR_LIST_STALE_TIME,
  })
}

interface ConnectMemberAccountParams {
  knowledgeBaseId: string
  connectorId: string
  /** Search sources only: the server opens provider OAuth directly and reports its completion. */
  directOAuth: boolean
}

/**
 * Connects the viewer's own account to a per-member connector. Desktop and
 * direct OAuth settle when the connection completes. An ordinary knowledge
 * base hands the viewer an invitation page in a new tab that reports nothing
 * back, so it refreshes each time the viewer returns to this tab until the
 * viewer's membership reads `connected`. The listener belongs to the attempt's
 * abort signal, so a newer attempt or unmount removes it.
 */
export function useStartConnectorMemberEnrollment() {
  const queryClient = useQueryClient()
  const { isWindowClosed, begin } = useConnectionAttempts()
  const refresh = (knowledgeBaseId: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: connectorKeys.lists(knowledgeBaseId) }),
      queryClient.invalidateQueries({ queryKey: credentialGroupKeys.details() }),
      queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() }),
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() }),
    ])
  const mutation = useMutation({
    mutationFn: async ({
      knowledgeBaseId,
      connectorId,
      directOAuth,
    }: ConnectMemberAccountParams) => {
      const { controller, onWindowClosedChange } = begin()
      const params = { id: knowledgeBaseId, connectorId }
      const completionId = directOAuth ? generateId() : undefined
      if (isDesktopApp()) {
        await connectDesktopSource(
          { kind: 'member-enrollment', params, completionId },
          controller.signal
        )
        return true
      }
      if (completionId) {
        await connectCredentialGroupInPopup(
          completionId,
          async (signal) => ({
            invitationLink: (
              await startConnectorMemberEnrollment({
                knowledgeBaseId,
                connectorId,
                oauthCompletionId: completionId,
                signal,
              })
            ).url,
          }),
          controller.signal,
          onWindowClosedChange
        )
        return true
      }
      const tab = window.open('about:blank', '_blank')
      if (tab) tab.opener = null
      try {
        const { url } = await startConnectorMemberEnrollment({
          knowledgeBaseId,
          connectorId,
          signal: controller.signal,
        })
        if (tab) tab.location.replace(url)
        else window.location.assign(url)
      } catch (error) {
        tab?.close()
        throw error
      }
      const refreshUntilConnected = async () => {
        if (document.visibilityState !== 'visible') return
        await refresh(knowledgeBaseId)
        const connector = getCachedConnector(queryClient, knowledgeBaseId, connectorId)
        if (connector?.viewerMembership === 'connected') controller.abort()
      }
      document.addEventListener('visibilitychange', () => void refreshUntilConnected(), {
        signal: controller.signal,
      })
      return false
    },
    onSettled: (completed, _error, { knowledgeBaseId }) =>
      completed === false ? undefined : refresh(knowledgeBaseId),
  })
  return { ...mutation, isPending: mutation.isPending && !isWindowClosed }
}

/**
 * Moves a connector between workspace and members mode. The switch rewrites
 * document access, so everything under the base is refetched: the connector
 * list and detail for the new mode and member state, and the document lists
 * and per-document caches whose rows and chunks may have become hidden or
 * visible.
 */
export function useUpdateConnectorAccess() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: updateConnectorAccess,
    onSettled: (_data, _error, { knowledgeBaseId }) => {
      queryClient.invalidateQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentLists(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentDetails(knowledgeBaseId) })
      queryClient.invalidateQueries({
        queryKey: knowledgeKeys.detail(knowledgeBaseId),
        exact: true,
      })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() })
      void invalidateConnectorAccounts(queryClient)
    },
  })
}

interface DeleteConnectorParams {
  knowledgeBaseId: string
  connectorId: string
  deleteDocuments?: boolean
}

async function deleteConnector({
  knowledgeBaseId,
  connectorId,
  deleteDocuments,
}: DeleteConnectorParams): Promise<void> {
  await requestJson(deleteKnowledgeConnectorContract, {
    params: { id: knowledgeBaseId, connectorId },
    query: { deleteDocuments },
  })
}

interface UseDeleteConnectorOptions {
  onSuccess?: () => void
}

export function useDeleteConnector(options?: UseDeleteConnectorOptions) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: deleteConnector,
    /** Run before invalidation can unmount the source page on a 404 response. */
    onSuccess: () => options?.onSuccess?.(),
    /**
     * Removing a connector deletes or hides its documents, so the document
     * lists, the base's own totals, and the per-document caches move.
     * Invalidating `knowledgeKeys.detail` as a prefix would also refetch every
     * other query under the base.
     */
    onSettled: (_data, error, { knowledgeBaseId, connectorId }) => {
      if (error) {
        queryClient.invalidateQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      } else {
        queryClient.invalidateQueries({ queryKey: connectorKeys.lists(knowledgeBaseId) })
        queryClient.invalidateQueries({ queryKey: connectorKeys.restorable(knowledgeBaseId) })
        /** Retire stale detail pages without fetching the just-deleted resource during navigation. */
        void queryClient.cancelQueries({
          queryKey: connectorKeys.detail(knowledgeBaseId, connectorId),
        })
        queryClient.invalidateQueries({
          queryKey: connectorKeys.detail(knowledgeBaseId, connectorId),
          refetchType: 'none',
        })
      }
      queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentLists(knowledgeBaseId) })
      queryClient.invalidateQueries({
        queryKey: knowledgeKeys.detail(knowledgeBaseId),
        exact: true,
      })
      /**
       * Deleted documents, and kept ones a retention policy now hides, leave any
       * per-document detail, chunk page, or chunk search cached for them pointing
       * at a row nobody can read. The ids are not in the response, so this is the
       * narrowest prefix that reaches all of them.
       */
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentDetails(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.lists() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() })
    },
  })
}

interface RestoreConnectorParams {
  knowledgeBaseId: string
  connectorId: string
}

async function restoreConnector({
  knowledgeBaseId,
  connectorId,
}: RestoreConnectorParams): Promise<void> {
  await requestJson(restoreKnowledgeConnectorContract, {
    params: { id: knowledgeBaseId, connectorId },
  })
}

/**
 * Brings a disconnected connector and its hidden documents back. A refused restore refetches
 * nothing: the refetch would drop the source's row, and with it the reason shown there.
 */
export function useRestoreConnector() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: restoreConnector,
    onSuccess: (_data, { knowledgeBaseId }) => {
      queryClient.invalidateQueries({ queryKey: connectorKeys.lists(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: connectorKeys.restorable(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentLists(knowledgeBaseId) })
      queryClient.invalidateQueries({
        queryKey: knowledgeKeys.detail(knowledgeBaseId),
        exact: true,
      })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentDetails(knowledgeBaseId) })
      queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.lists() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() })
    },
  })
}

interface TriggerSyncParams {
  knowledgeBaseId: string
  connectorId: string
}

async function triggerSync({ knowledgeBaseId, connectorId }: TriggerSyncParams): Promise<void> {
  await requestJson(triggerKnowledgeConnectorSyncContract, {
    params: { id: knowledgeBaseId, connectorId },
    query: {},
  })
}

export function useTriggerSync() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: triggerSync,
    /**
     * The server marks the connector `pending` as it queues the sync, so the
     * optimistic write here only covers the request's own round trip — after
     * which the refetch below carries the same status and the list's sync poll
     * takes over through `pending` → `syncing` → `active`.
     */
    onMutate: async ({ knowledgeBaseId, connectorId }) => {
      await queryClient.cancelQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      return optimisticallyQueueSync(queryClient, knowledgeBaseId, connectorId)
    },
    /**
     * Rolling back also stops the poll the optimistic `pending` started, so a
     * refused sync does not leave the row spinning.
     */
    onError: (_error, { knowledgeBaseId, connectorId }, previous) => {
      queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
      if (previous) {
        setCachedConnectorStatus(queryClient, knowledgeBaseId, connectorId, previous)
      }
      /** Preserve concurrent member sync patches after restoring this connector. */
      if (!previous || !('memberSyncStatus' in previous)) {
        queryClient.invalidateQueries({ queryKey: connectorKeys.all(knowledgeBaseId) })
      }
    },

    /** An early poll can read idle before dispatch marks pending; reconcile after the request settles. */
    onSettled: (_data, error, { knowledgeBaseId, connectorId }) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() }),
        queryClient.invalidateQueries({
          queryKey: connectorKeys.detail(knowledgeBaseId, connectorId),
          exact: true,
        }),
        ...(!error
          ? [queryClient.invalidateQueries({ queryKey: connectorKeys.lists(knowledgeBaseId) })]
          : []),
      ]),
  })
}

type ConnectorDocumentListOptions = Partial<
  Pick<ConnectorDocumentsQuery, 'includeExcluded' | 'failedOnly' | 'filter' | 'search'>
>

const connectorDocumentKeys = {
  all: (knowledgeBaseId?: string, connectorId?: string) =>
    [...connectorKeys.detail(knowledgeBaseId, connectorId), 'documents'] as const,
  lists: (knowledgeBaseId?: string, connectorId?: string) =>
    [...connectorDocumentKeys.all(knowledgeBaseId, connectorId), 'list'] as const,
  list: (knowledgeBaseId?: string, connectorId?: string, options?: ConnectorDocumentListOptions) =>
    [...connectorDocumentKeys.lists(knowledgeBaseId, connectorId), options] as const,
}

async function fetchConnectorDocuments(
  knowledgeBaseId: string,
  connectorId: string,
  options: ConnectorDocumentListOptions,
  offset: number,
  signal?: AbortSignal
): Promise<ConnectorDocumentsData> {
  const result = await requestJson(listKnowledgeConnectorDocumentsContract, {
    params: { id: knowledgeBaseId, connectorId },
    query: {
      ...options,
      limit: MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE,
      offset,
    },
    signal,
  })

  return result.data
}

export function useConnectorDocuments(
  knowledgeBaseId?: string,
  connectorId?: string,
  options?: ConnectorDocumentListOptions
) {
  const query = {
    includeExcluded: options?.filter ? undefined : (options?.includeExcluded ?? false),
    failedOnly: options?.filter ? undefined : (options?.failedOnly ?? false),
    filter: options?.filter,
    search: options?.search?.trim() || undefined,
  }
  const documents = useInfiniteQuery({
    queryKey: connectorDocumentKeys.list(knowledgeBaseId, connectorId, query),
    queryFn: ({ signal, pageParam }) =>
      fetchConnectorDocuments(
        knowledgeBaseId as string,
        connectorId as string,
        query,
        pageParam,
        signal
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) => {
      const loadedCount = pages.reduce((total, page) => total + page.documents.length, 0)
      const hasMore =
        lastPage.hasMore ?? lastPage.documents.length === MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE
      if (!hasMore || lastPage.documents.length === 0) return undefined
      return loadedCount
    },
    enabled: Boolean(knowledgeBaseId && connectorId),
    staleTime: CONNECTOR_DOCUMENT_LIST_STALE_TIME,
    placeholderData: keepPreviousData,
  })
  return documents
}

interface ConnectorDocumentMutationParams {
  knowledgeBaseId: string
  connectorId: string
  documentIds: string[]
}

/**
 * Excluding or restoring moves the connector's own document list, the base's
 * document lists that render those rows, and the base's totals.
 * `knowledgeKeys.detail` is invalidated `exact` for that last one — as a prefix
 * it would subsume every key here and refetch the base's chunk pages and chunk
 * searches too. The affected rows are named in the request, so each one is
 * invalidated directly rather than through a wider prefix.
 */
function invalidateConnectorDocumentChange(
  queryClient: QueryClient,
  { knowledgeBaseId, connectorId, documentIds }: ConnectorDocumentMutationParams
) {
  queryClient.invalidateQueries({
    queryKey: connectorDocumentKeys.lists(knowledgeBaseId, connectorId),
  })
  queryClient.invalidateQueries({ queryKey: knowledgeKeys.documentLists(knowledgeBaseId) })
  queryClient.invalidateQueries({ queryKey: knowledgeKeys.detail(knowledgeBaseId), exact: true })
  queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() })

  /**
   * One pass over the cache rather than one per id — `documentIds` reaches
   * `MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_MUTATION_ITEMS`, and every
   * `invalidateQueries` call scans the whole cache. The prefix filter already
   * restricts matches to `documentDetails`, under which `document()` puts the
   * id at the position read here.
   */
  const affected = new Set(documentIds)
  const documentDetailsPrefix = knowledgeKeys.documentDetails(knowledgeBaseId)
  queryClient.invalidateQueries({
    queryKey: documentDetailsPrefix,
    predicate: (query) => affected.has(query.queryKey[documentDetailsPrefix.length] as string),
  })
  queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
}

async function excludeConnectorDocuments({
  knowledgeBaseId,
  connectorId,
  documentIds,
}: ConnectorDocumentMutationParams): Promise<{ excludedCount: number }> {
  const result = await requestJson(patchKnowledgeConnectorDocumentsContract, {
    params: { id: knowledgeBaseId, connectorId },
    body: { operation: 'exclude', documentIds },
  })

  return { excludedCount: result.data.excludedCount ?? 0 }
}

export function useExcludeConnectorDocument() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: excludeConnectorDocuments,
    onSettled: (_data, _error, variables) =>
      invalidateConnectorDocumentChange(queryClient, variables),
  })
}

async function restoreConnectorDocuments({
  knowledgeBaseId,
  connectorId,
  documentIds,
}: ConnectorDocumentMutationParams): Promise<{ restoredCount: number }> {
  const result = await requestJson(patchKnowledgeConnectorDocumentsContract, {
    params: { id: knowledgeBaseId, connectorId },
    body: { operation: 'restore', documentIds },
  })

  return { restoredCount: result.data.restoredCount ?? 0 }
}

export function useRestoreConnectorDocument() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: restoreConnectorDocuments,
    onSettled: (_data, _error, variables) =>
      invalidateConnectorDocumentChange(queryClient, variables),
  })
}

export function usePrepareSearchSource() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: PrepareSearchSourceBody) =>
      (await requestJson(prepareSearchSourceContract, { body })).data,
    onSuccess: (_data, body) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.lists() }),
        queryClient.invalidateQueries({
          queryKey: searchIndexKeys.detail(resourceScopeFromOwner(body)),
        }),
        queryClient.invalidateQueries({
          queryKey: searchSourceKeys.list(resourceScopeFromOwner(body)),
        }),
        invalidateConnectorAccounts(queryClient),
      ]),
  })
}
