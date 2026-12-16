import { GLEAN_IMPORT_UNFINISHED_RUN_STATUSES } from '@sim/db/constants'
import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type GleanImport,
  type GleanImportAdoptionMember,
  type GleanImportItemsQuery,
  type GleanImportReport,
  type GleanImportRun,
  type GleanImportSettings,
  getGleanImportAdoptionContract,
  getGleanImportContract,
  getGleanImportReportContract,
  getGleanImportSettingsContract,
  listGleanImportAdoptionMembersContract,
  listGleanImportItemsContract,
  remindGleanImportMembersContract,
  type StartGleanImportRunBody,
  startGleanImportPreviewContract,
  startGleanImportRunContract,
  type UpdateGleanImportSelectionBody,
  type UpdateGleanImportSettingsBody,
  updateGleanImportSelectionContract,
  updateGleanImportSettingsContract,
} from '@/lib/api/contracts/glean-import'
import type { GleanImportSection } from '@/lib/glean/import/ledger'

const GLEAN_IMPORT_STALE_TIME = 10 * 1000
/** The server counts a running import every few seconds, so asking more often shows nothing new. */
const GLEAN_IMPORT_POLL_MS = 5 * 1000
/** A paused run waits for an admin, which can take days. */
const GLEAN_IMPORT_PAUSED_POLL_MS = 30 * 1000

type AdoptionState = GleanImportAdoptionMember['state']

const gleanImportKeys = {
  all: ['glean-import'] as const,
  organization: (organizationId: string) => [...gleanImportKeys.all, organizationId] as const,
  detail: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'detail'] as const,
  reports: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'report'] as const,
  report: (organizationId: string, asOf: string) =>
    [...gleanImportKeys.reports(organizationId), asOf] as const,
  itemLists: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'items'] as const,
  items: (
    organizationId: string,
    section: GleanImportSection,
    filter: GleanImportItemsQuery['filter'],
    search: string | undefined,
    asOf: string
  ) =>
    [
      ...gleanImportKeys.itemLists(organizationId),
      section,
      filter ?? '',
      search ?? '',
      asOf,
    ] as const,
  settings: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'settings'] as const,
  adoption: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'adoption'] as const,
  adoptionMembers: (organizationId: string, state: AdoptionState | undefined) =>
    [...gleanImportKeys.adoption(organizationId), 'members', state ?? ''] as const,
  selection: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'selection'] as const,
}

/** Queued, running, or held by an admin's pause: it goes on without the person doing anything. */
export function isRunGoing(run: GleanImportRun | null): boolean {
  return (
    run !== null && GLEAN_IMPORT_UNFINISHED_RUN_STATUSES.some((status) => status === run.status)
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
    /** A daily run, another tab or an admin's pause changes this without the page doing anything. */
    refetchOnWindowFocus: true,
  })
}

/** The person's items counted by type, as they are now. */
export function useGleanImportReport(
  organizationId: string,
  asOf: string,
  { enabled }: { enabled: boolean }
) {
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
  })
}

/** Shows the run the server answered with at once, so the page never waits for the next read. */
async function showRun(client: QueryClient, organizationId: string, run: GleanImportRun) {
  const queryKey = gleanImportKeys.detail(organizationId)
  await client.cancelQueries({ queryKey })
  client.setQueryData<GleanImport>(queryKey, (current) => current && { ...current, latestRun: run })
  await client.invalidateQueries({ queryKey })
}

export function useStartGleanImportPreview(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson(startGleanImportPreviewContract, { params: { id: organizationId } }),
    onSuccess: ({ run }) => showRun(client, organizationId, run),
    onError: () => client.invalidateQueries({ queryKey: gleanImportKeys.detail(organizationId) }),
  })
}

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
  body: UpdateGleanImportSelectionBody,
  sectionOfItems: GleanImportSection | undefined
) {
  if (!report) return report
  return {
    ...report,
    sections: report.sections.map((section) => {
      const mode = body.sections?.find((change) => change.section === section.section)?.mode
      if (mode)
        return { ...section, mode, selected: mode === 'all_except_excluded' ? section.found : 0 }
      if (section.section !== sectionOfItems || !body.items) return section
      const change = body.items.reduce((sum, { selected }) => sum + (selected ? 1 : -1), 0)
      const selected = Math.min(section.found, Math.max(0, section.selected + change))
      return { ...section, selected }
    }),
  }
}

interface UpdateGleanImportSelectionVariables {
  body: UpdateGleanImportSelectionBody
  /** The type the named items are in, whose count changes with them. */
  section?: GleanImportSection
}

/**
 * Changes what comes over. Changes show at once and are saved one after another, in the order they
 * were made; the last to finish reads back what the server now holds.
 */
export function useUpdateGleanImportSelection(organizationId: string) {
  const client = useQueryClient()
  const mutationKey = gleanImportKeys.selection(organizationId)
  const detailKey = gleanImportKeys.detail(organizationId)
  const reportsKey = gleanImportKeys.reports(organizationId)
  const itemsKey = gleanImportKeys.itemLists(organizationId)
  const show = ({ body, section }: UpdateGleanImportSelectionVariables) => {
    client.setQueriesData<ItemPages>({ queryKey: itemsKey }, (data) => tickItems(data, body))
    client.setQueriesData<GleanImportReport>({ queryKey: reportsKey }, (report) =>
      tickReport(report, body, section)
    )
    const { keepImporting } = body
    if (keepImporting === undefined) return
    client.setQueryData<GleanImport>(
      detailKey,
      (current) => current && { ...current, keepImporting }
    )
  }
  /**
   * A type with nothing left ticked brings nothing new either, so it is turned off whole. Asked as
   * the change is sent: one before it may have failed and been put back since it was made.
   */
  const isEmptied = (section: GleanImportSection) =>
    client
      .getQueriesData<GleanImportReport>({ queryKey: reportsKey, type: 'active' })
      .some(([, report]) =>
        report?.sections.some((row) => row.section === section && row.selected === 0)
      )
  return useMutation({
    mutationKey,
    scope: { id: mutationKey.join(':') },
    mutationFn: ({ body, section }: UpdateGleanImportSelectionVariables) =>
      requestJson(updateGleanImportSelectionContract, {
        params: { id: organizationId },
        body:
          body.items && section && isEmptied(section)
            ? { ...body, sections: [{ section, mode: 'only_selected' }] }
            : body,
      }),
    onMutate: async (variables) => {
      await client.cancelQueries({ queryKey: gleanImportKeys.organization(organizationId) })
      show(variables)
    },
    onError: (_error, { body, section }) => {
      if (body.keepImporting !== undefined) {
        show({ body: { keepImporting: !body.keepImporting } })
      }
      if (!body.items) return
      const items = body.items.map(({ id, selected }) => ({ id, selected: !selected }))
      show({ body: { items }, section })
    },
    onSettled: async (_data, error) => {
      if (!error && client.isMutating({ mutationKey }) > 1) return
      /** A single tick is already shown in full; what a whole type's tick reaches, the server knows. */
      const needsItems = client
        .getMutationCache()
        .findAll({ mutationKey })
        .some(
          ({ state }) =>
            state.error !== null ||
            (state.variables as UpdateGleanImportSelectionVariables | undefined)?.body.sections
        )
      await Promise.all([
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: reportsKey }),
        needsItems && client.invalidateQueries({ queryKey: itemsKey }),
      ])
    },
  })
}

/** Whether a change to what comes over has yet to be saved, so an import would not know of it. */
export function useIsSavingGleanImportSelection(organizationId: string): boolean {
  return useIsMutating({ mutationKey: gleanImportKeys.selection(organizationId) }) > 0
}

/** After the person signs in to Glean or out of it. */
export function useRefreshGleanImport(organizationId: string) {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: gleanImportKeys.organization(organizationId) })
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

/** The most people one request may remind. */
const REMIND_BATCH = 500

/** Reminds everyone who has not imported. Anyone reminded in the last few days is left alone. */
export function useRemindGleanImportMembers(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const userIds: string[] = []
      for (const state of ['not_started', 'connected'] as const) {
        let cursor: string | undefined
        do {
          const page = await requestJson(listGleanImportAdoptionMembersContract, {
            params: { id: organizationId },
            query: { state, cursor },
          })
          userIds.push(...page.members.map((member) => member.userId))
          cursor = page.nextCursor ?? undefined
        } while (cursor)
      }
      const total = { reminded: 0, skipped: 0 }
      for (let start = 0; start < userIds.length; start += REMIND_BATCH) {
        const { reminded, skipped } = await requestJson(remindGleanImportMembersContract, {
          params: { id: organizationId },
          body: { userIds: userIds.slice(start, start + REMIND_BATCH) },
        })
        total.reminded += reminded
        total.skipped += skipped
      }
      return total
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: gleanImportKeys.adoption(organizationId) }),
  })
}
