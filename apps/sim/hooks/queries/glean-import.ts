import { useCallback } from 'react'
import { SOURCE_IMPORT_UNFINISHED_RUN_STATUSES } from '@sim/db/constants'
import { toast } from '@sim/emcn'
import {
  keepPreviousData,
  type QueryClient,
  type QueryKey,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  getGleanImportAdoptionContract,
  getGleanImportContract,
  getGleanImportReportContract,
  getGleanImportSettingsContract,
  getGleanOrganizationImportContract,
  type GleanImport,
  type GleanImportAdoptionMember,
  type GleanImportItem,
  type GleanImportItemsQuery,
  type GleanImportReport,
  type GleanImportRun,
  type GleanImportSettings,
  type GleanOrganizationImport,
  type GleanOrganizationRun,
  listGleanImportAdoptionMembersContract,
  listGleanImportItemsContract,
  listGleanOrganizationItemsContract,
  listGleanOrganizationResultsContract,
  remindGleanImportMembersContract,
  type StartGleanImportRunBody,
  startGleanImportRunContract,
  type StartGleanOrganizationRunBody,
  startGleanOrganizationRunContract,
  type UpdateGleanImportItemBody,
  updateGleanImportItemContract,
  type UpdateGleanImportSelectionBody,
  updateGleanImportSelectionContract,
  type UpdateGleanImportSettingsBody,
  updateGleanImportSettingsContract,
} from '@/lib/api/contracts/glean-import'
import {
  GLEAN_AGENT_STEPS,
  GLEAN_ORGANIZATION_MAX_PAGE_SIZE,
  type GleanImportSection,
} from '@/lib/glean/import/ledger'
import { gleanImportKeys } from '@/hooks/queries/utils/glean-import-keys'

const GLEAN_IMPORT_STALE_TIME = 10 * 1000
/** The server counts a running import every few seconds, so asking more often shows nothing new. */
const GLEAN_IMPORT_POLL_MS = 5 * 1000
/** A run that stopped when imports were turned off waits for an admin, which can take days. */
const GLEAN_IMPORT_PAUSED_POLL_MS = 30 * 1000

type AdoptionState = GleanImportAdoptionMember['state']

/** Queued, running, or held by an admin's pause: it goes on without the person doing anything. */
export function isRunGoing(run: GleanImportRun | null): boolean {
  return (
    run !== null && SOURCE_IMPORT_UNFINISHED_RUN_STATUSES.some((status) => status === run.status)
  )
}

/**
 * What the person's items were last changed by. Part of the key of everything counted from them, so
 * a run that ends is followed by a fresh count instead of the one taken while it ran.
 */
export function itemsAsOf(run: GleanImportRun | null): string {
  return run ? `${run.id}:${isRunGoing(run) ? 'going' : run.status}` : ''
}

/** Where the person's import stands, kept current while a run is going. */
export function useGleanImport(organizationId: string) {
  const refetchOnWindowFocus = useRefetchChoicesOnFocus(organizationId)
  return useQuery({
    queryKey: gleanImportKeys.detail(organizationId),
    queryFn: async ({ signal }) => {
      const data = await requestJson(getGleanImportContract, {
        params: { id: organizationId },
        signal,
      })
      return data.import
    },
    staleTime: GLEAN_IMPORT_STALE_TIME,
    refetchInterval: ({ state }) => {
      const run = state.data?.latestRun ?? null
      if (!isRunGoing(run)) return false
      return run?.status === 'paused' ? GLEAN_IMPORT_PAUSED_POLL_MS : GLEAN_IMPORT_POLL_MS
    },
    // A scheduled run, another tab or an admin changes this without the page doing anything.
    refetchOnWindowFocus,
  })
}

/**
 * Another tab can change the choices without starting a run, so coming back reads them again. Not
 * while a choice is being saved: that shows what the person picked, and reads again once done.
 */
function useRefetchChoicesOnFocus(organizationId: string) {
  const client = useQueryClient()
  return useCallback(
    () => client.isMutating({ mutationKey: gleanImportKeys.selection(organizationId) }) === 0,
    [client, organizationId]
  )
}

/** The person's items counted by type, as they are now. */
export function useGleanImportReport(
  organizationId: string,
  asOf: string,
  { enabled }: { enabled: boolean }
) {
  const refetchOnWindowFocus = useRefetchChoicesOnFocus(organizationId)
  return useQuery({
    queryKey: gleanImportKeys.report(organizationId, asOf),
    queryFn: async ({ signal }) => {
      const { report } = await requestJson(getGleanImportReportContract, {
        params: { id: organizationId },
        signal,
      })
      return report
    },
    enabled,
    staleTime: GLEAN_IMPORT_STALE_TIME,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus,
  })
}

interface UseGleanImportItemsOptions {
  section: GleanImportSection
  filter?: GleanImportItemsQuery['filter']
  search?: string
  asOf: string
}

/** One type's items, newest first. */
export function useGleanImportItems(
  organizationId: string,
  { section, filter, search, asOf }: UseGleanImportItemsOptions
) {
  const refetchOnWindowFocus = useRefetchChoicesOnFocus(organizationId)
  return useInfiniteQuery({
    queryKey: gleanImportKeys.items(organizationId, section, filter, search, asOf),
    queryFn: ({ signal, pageParam }) =>
      requestJson(listGleanImportItemsContract, {
        params: { id: organizationId },
        query: { section, filter, search, cursor: pageParam },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: GLEAN_IMPORT_STALE_TIME,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus,
  })
}

/** Shows the run the server answered with at once, so the page never waits for the next read. */
async function showRun(client: QueryClient, organizationId: string, run: GleanImportRun) {
  const queryKey = gleanImportKeys.detail(organizationId)
  await client.cancelQueries({ queryKey })
  client.setQueryData<GleanImport>(queryKey, (current) => current && { ...current, latestRun: run })
  await client.invalidateQueries({ queryKey })
}

/** Starts looking through the person's Glean, importing from it, or trying again what failed. */
export function useStartGleanImportRun(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: StartGleanImportRunBody) =>
      requestJson(startGleanImportRunContract, { params: { id: organizationId }, body }),
    onSuccess: ({ run }) => showRun(client, organizationId, run),
    onError: () => client.invalidateQueries({ queryKey: gleanImportKeys.detail(organizationId) }),
  })
}

type ItemPages = { pages: { items: { id: string; section: string; selected: boolean }[] }[] }

/** What a change will have done once saved, for showing it before it is. */
function tickItems(data: ItemPages | undefined, body: UpdateGleanImportSelectionBody) {
  if (!data) return data
  const modes = new Map(body.sections?.map(({ section, mode }) => [section as string, mode]))
  const named = new Map(body.items?.map(({ id, selected }) => [id, selected]))
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((item) => {
        const mode = modes.get(item.section)
        const selected = named.get(item.id) ?? (mode ? mode === 'all_except_excluded' : undefined)
        return selected === undefined ? item : { ...item, selected }
      }),
    })),
  }
}

function tickReport(
  report: GleanImportReport | undefined,
  { body, section: sectionOfItems, status }: UpdateGleanImportSelectionVariables
) {
  if (!report) return report
  return {
    ...report,
    sections: report.sections.map((section) => {
      const mode = body.sections?.find((change) => change.section === section.section)?.mode
      const { found, tickable, tickableSelected } = section
      if (mode === 'all_except_excluded') {
        const selected = section.selected - tickableSelected + tickable
        return { ...section, mode, selected, tickableSelected: tickable }
      }
      if (mode) return { ...section, mode, selected: 0, tickableSelected: 0 }
      if (section.section !== sectionOfItems || !body.items) return section
      const change = body.items.reduce((sum, { selected }) => sum + (selected ? 1 : -1), 0)
      const within = (most: number, count: number) => Math.min(most, Math.max(0, count + change))
      return {
        ...section,
        selected: within(found, section.selected),
        // Right for nearly every item. The reading after the save corrects the rest.
        tickableSelected: within(tickable, tickableSelected),
        importedSelected:
          status === 'imported'
            ? within(section.imported, section.importedSelected)
            : section.importedSelected,
        deletedInSim:
          status === 'deleted_in_sim' ? within(found, section.deletedInSim) : section.deletedInSim,
      }
    }),
  }
}

interface UpdateGleanImportSelectionVariables {
  body: UpdateGleanImportSelectionBody
  /** The type the named items are in, whose count changes with them. */
  section?: GleanImportSection
  /** What had become of them, which the counts tell apart. */
  status?: GleanImportItem['status']
}

/**
 * Changes what comes over. Changes show at once and are saved one after another, in the order they
 * were made; the last to finish reads back what the server now holds, so a reading never replaces a
 * choice still waiting to be saved.
 */
export function useUpdateGleanImportSelection(organizationId: string) {
  const client = useQueryClient()
  const mutationKey = gleanImportKeys.selection(organizationId)
  const detailKey = gleanImportKeys.detail(organizationId)
  const reportsKey = gleanImportKeys.reports(organizationId)
  const itemsKey = gleanImportKeys.itemLists(organizationId)

  const show = (change: UpdateGleanImportSelectionVariables) => {
    const { body } = change
    client.setQueriesData<ItemPages>({ queryKey: itemsKey }, (data) => tickItems(data, body))
    client.setQueriesData<GleanImportReport>({ queryKey: reportsKey }, (report) =>
      tickReport(report, change)
    )
    const { keepImporting } = body
    if (keepImporting === undefined) return
    client.setQueryData<GleanImport>(
      detailKey,
      (current) => current && { ...current, keepImporting }
    )
  }

  /** What of a finished change no change still waiting replaces. */
  const notReplaced = (variables: UpdateGleanImportSelectionVariables) => {
    const waiting = client
      .getMutationCache()
      .findAll({ mutationKey, status: 'pending' })
      .map(({ state }) => state.variables as UpdateGleanImportSelectionVariables | undefined)
      .filter((other) => other !== undefined && other !== variables)
      .map((other) => other?.body)
    const named = new Set(waiting.flatMap((body) => body?.items?.map(({ id }) => id) ?? []))
    const isSectionReplaced = waiting.some((body) =>
      body?.sections?.some(({ section }) => section === variables.section)
    )
    return {
      items: isSectionReplaced
        ? []
        : (variables.body.items ?? []).filter(({ id }) => !named.has(id)),
      keepImporting: waiting.some((body) => body?.keepImporting !== undefined)
        ? undefined
        : variables.body.keepImporting,
    }
  }

  const takeSnapshot = () => ({
    reports: client.getQueriesData<GleanImportReport>({ queryKey: reportsKey }),
    items: client.getQueriesData<ItemPages>({ queryKey: itemsKey }),
  })

  /** A first load that began before the save is otherwise kept, with what it read then. */
  const readAgain = async (queryKey: QueryKey) => {
    await client.cancelQueries({ queryKey })
    await client.invalidateQueries({ queryKey })
  }

  return useMutation({
    mutationKey,
    scope: { id: mutationKey.join(':') },
    mutationFn: ({ body }: UpdateGleanImportSelectionVariables) =>
      requestJson(updateGleanImportSelectionContract, { params: { id: organizationId }, body }),
    onMutate: async (variables) => {
      const snapshot = variables.body.sections ? takeSnapshot() : undefined
      await Promise.all([
        client.cancelQueries({ queryKey: detailKey }),
        client.cancelQueries({ queryKey: reportsKey }),
        client.cancelQueries({ queryKey: itemsKey }),
      ])
      show(variables)
      return snapshot
    },
    // Here, not where it is called: a caller hears only of its latest change, and any can fail.
    onError: (error, variables, snapshot) => {
      toast.error("Couldn't save choice", { description: getUserFacingErrorMessage(error, '') })
      // With more waiting, the reading that follows them puts a type back instead.
      if (snapshot && client.isMutating({ mutationKey }) === 1) {
        for (const [key, data] of [...snapshot.reports, ...snapshot.items]) {
          client.setQueryData(key, data)
        }
      }
      const { items, keepImporting } = notReplaced(variables)
      if (keepImporting !== undefined) show({ body: { keepImporting: !keepImporting } })
      if (items.length === 0) return
      show({
        body: { items: items.map(({ id, selected }) => ({ id, selected: !selected })) },
        section: variables.section,
        status: variables.status,
      })
    },
    onSettled: async () => {
      if (client.isMutating({ mutationKey }) > 1) return
      // Not waited for: an import starts from what is saved, not from what the lists show.
      void readAgain(itemsKey)
      await Promise.all([client.invalidateQueries({ queryKey: detailKey }), readAgain(reportsKey)])
    },
  })
}

/**
 * Records that a step is done, which takes an agent off one of the lists of what is left to do, and
 * reads the lists and counts again. It is saved in turn with the choices: one still waiting was made
 * later and is followed by the same reading, which starting now would undo it on the page.
 */
export function useUpdateGleanImportItem(organizationId: string) {
  const client = useQueryClient()
  const mutationKey = gleanImportKeys.itemUpdate(organizationId)
  const selectionKey = gleanImportKeys.selection(organizationId)
  return useMutation({
    mutationKey,
    scope: { id: selectionKey.join(':') },
    mutationFn: ({ itemId, ...body }: { itemId: string } & UpdateGleanImportItemBody) =>
      requestJson(updateGleanImportItemContract, { params: { id: organizationId, itemId }, body }),
    onError: (error) =>
      toast.error("Couldn't save choice", { description: getUserFacingErrorMessage(error, '') }),
    // After a failure too, since those saved before it left the reading to the last.
    onSettled: async () => {
      if (client.isMutating({ mutationKey }) > 1) return
      if (client.isMutating({ mutationKey: selectionKey }) > 0) return
      const changed: QueryKey[] = [
        gleanImportKeys.reports(organizationId),
        ...GLEAN_AGENT_STEPS.map((step) => gleanImportKeys.itemView(organizationId, step)),
      ]
      // A first load that began before the save is otherwise kept, with what it read then.
      await Promise.all(changed.map((queryKey) => client.cancelQueries({ queryKey })))
      await Promise.all(changed.map((queryKey) => client.invalidateQueries({ queryKey })))
    },
  })
}

/** Whether a change to what comes over has yet to be saved, so an import would not know of it. */
export function useIsSavingGleanImportSelection(organizationId: string): boolean {
  return useIsMutating({ mutationKey: gleanImportKeys.selection(organizationId) }) > 0
}

/** After the person signs in to Glean. */
export function useRefreshGleanImport(organizationId: string) {
  const client = useQueryClient()
  return useCallback(
    () => client.invalidateQueries({ queryKey: gleanImportKeys.organization(organizationId) }),
    [client, organizationId]
  )
}

/** The organization's import as its admins set it up. */
export function useGleanImportSettings(organizationId: string) {
  return useQuery({
    queryKey: gleanImportKeys.settings(organizationId),
    queryFn: async ({ signal }) => {
      const { settings } = await requestJson(getGleanImportSettingsContract, {
        params: { id: organizationId },
        signal,
      })
      return settings
    },
    staleTime: GLEAN_IMPORT_STALE_TIME,
  })
}

export function useUpdateGleanImportSettings(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: UpdateGleanImportSettingsBody) =>
      requestJson(updateGleanImportSettingsContract, { params: { id: organizationId }, body }),
    onSuccess: async ({ settings }) => {
      const queryKey = gleanImportKeys.organization(organizationId)
      await client.cancelQueries({ queryKey })
      client.setQueryData<GleanImportSettings>(gleanImportKeys.settings(organizationId), settings)
      await client.invalidateQueries({ queryKey })
    },
  })
}

/** How many members have connected and imported. Counts only. */
export function useGleanImportAdoption(organizationId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: gleanImportKeys.adoption(organizationId),
    queryFn: async ({ signal }) => {
      const { adoption } = await requestJson(getGleanImportAdoptionContract, {
        params: { id: organizationId },
        signal,
      })
      return adoption
    },
    enabled,
    staleTime: GLEAN_IMPORT_STALE_TIME,
  })
}

/** Members by name, with how far each has come. */
export function useGleanImportAdoptionMembers(organizationId: string, state?: AdoptionState) {
  return useInfiniteQuery({
    queryKey: gleanImportKeys.adoptionMembers(organizationId, state),
    queryFn: ({ signal, pageParam }) =>
      requestJson(listGleanImportAdoptionMembersContract, {
        params: { id: organizationId },
        query: { state, cursor: pageParam },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: GLEAN_IMPORT_STALE_TIME,
    placeholderData: keepPreviousData,
  })
}

/** Reminds everyone who has not imported. Anyone reminded in the last few days is left alone. */
export function useRemindGleanImportMembers(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const remind = () =>
        requestJson(remindGleanImportMembersContract, {
          params: { id: organizationId },
        })
      /** The first answer says who had been reminded before; later ones count this round's too. */
      const first = await remind()
      let { reminded, hasMore } = first
      while (hasMore) {
        const next = await remind()
        reminded += next.reminded
        // None reminded is not the end: another admin can have reminded all of these meanwhile.
        hasMore = next.hasMore
      }
      return { reminded, skipped: first.skipped }
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: gleanImportKeys.adoption(organizationId) }),
  })
}

/** A listing takes seconds, and someone is waiting for it. */
const GLEAN_LISTING_POLL_MS = 2 * 1000

/** Where the organization's own import stands, kept current while it runs. For its admins. */
export function useGleanOrganizationImport(organizationId: string) {
  return useQuery({
    queryKey: gleanImportKeys.organizationImport(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getGleanOrganizationImportContract, { params: { id: organizationId }, signal }),
    staleTime: GLEAN_IMPORT_STALE_TIME,
    refetchInterval: ({ state }) => {
      const run = state.data?.run
      if (!run) return false
      if (run.status === 'paused') return GLEAN_IMPORT_PAUSED_POLL_MS
      return run.action === 'preview' ? GLEAN_LISTING_POLL_MS : GLEAN_IMPORT_POLL_MS
    },
    // Another admin may have run it meanwhile.
    refetchOnWindowFocus: true,
  })
}

/** Every page of a list that is searched, sorted and counted as a whole. */
async function readAllPages<T>(
  readPage: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor: string | null }>
): Promise<T[]> {
  const items: T[] = []
  let cursor: string | undefined
  do {
    const page = await readPage(cursor)
    items.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return items
}

/** All there is to add from a listing. Null while there is no listing to read. */
export function useGleanOrganizationItems(organizationId: string, listingRunId: string | null) {
  return useQuery({
    queryKey: gleanImportKeys.organizationItems(organizationId, listingRunId ?? ''),
    queryFn: ({ signal }) =>
      readAllPages((cursor) =>
        requestJson(listGleanOrganizationItemsContract, {
          params: { id: organizationId },
          query: { cursor, limit: GLEAN_ORGANIZATION_MAX_PAGE_SIZE },
          signal,
        })
      ),
    enabled: listingRunId !== null,
    staleTime: GLEAN_IMPORT_STALE_TIME,
  })
}

/**
 * What became of everything an import was for, read once for whoever looks. Null once another was
 * started since: the server only knows the latest, so what was read can be partly of that one.
 */
export function useGleanOrganizationResults(organizationId: string, runId: string) {
  return useQuery({
    queryKey: gleanImportKeys.organizationResults(organizationId, runId),
    queryFn: async ({ client, signal }) => {
      const params = { id: organizationId }
      const results = await readAllPages((cursor) =>
        requestJson(listGleanOrganizationResultsContract, {
          params,
          query: { cursor, limit: GLEAN_ORGANIZATION_MAX_PAGE_SIZE },
          signal,
        })
      )
      const state = await requestJson(getGleanOrganizationImportContract, { params, signal })
      if (state.lastImport?.id === runId && state.run?.action !== 'import') return results
      void client.invalidateQueries({
        queryKey: gleanImportKeys.organizationImport(organizationId),
      })
      return null
    },
    staleTime: Number.POSITIVE_INFINITY,
    // rq-lint-allow: staleTime is infinite; each open reads the latest run outcome once
    refetchOnMount: 'always',
  })
}

/** Shows the run at once. Its start is what makes the listing before it out of date. */
async function showOrganizationRun(
  client: QueryClient,
  organizationId: string,
  run: GleanOrganizationRun
) {
  const queryKey = gleanImportKeys.organizationImport(organizationId)
  await client.cancelQueries({ queryKey })
  client.setQueryData<GleanOrganizationImport>(
    queryKey,
    (current) => current && { ...current, run, listingRunId: null }
  )
  await client.invalidateQueries({ queryKey })
}

/** Starts looking for what the organization can bring, or adding what was picked from that. */
export function useStartGleanOrganizationRun(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: StartGleanOrganizationRunBody) =>
      requestJson(startGleanOrganizationRunContract, { params: { id: organizationId }, body }),
    onSuccess: ({ run }) => showOrganizationRun(client, organizationId, run),
    onError: (_error, { action }) => {
      // A refused import leaves the admin's picks on screen, which a newer listing would replace.
      if (action === 'import') return
      return client.invalidateQueries({
        queryKey: gleanImportKeys.organizationImport(organizationId),
      })
    },
  })
}
