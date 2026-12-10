import { z } from 'zod'
import type { ServerSelectorKey } from '@/lib/selectors/manifest'
import { resolveSelectorOAuthAccessToken } from '@/lib/selectors/server/credentials'
import {
  SelectorConnectionUnavailableError,
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import { fetchProviderJson } from '@/lib/selectors/server/providers/http'
import {
  detailSelectorResult,
  type ExecuteServerSelectorArgs,
  listSelectorResult,
  requireListRequest,
  type ServerSelectorAttachmentMap,
} from '@/lib/selectors/server/types'
import { autodeskApiUrl, autodeskHeaders, toFormaProjectId } from '@/tools/autodesk/shared'

type AutodeskFormaSelectorKey = Extract<ServerSelectorKey, 'autodesk.issueTypes'>

const PAGE_SIZE = 100
/** The Issues API has no single-subtype endpoint, so a detail scans this many type pages. */
const MAX_DETAIL_PAGES = 20

const subtypeSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(1_000).nullable().optional(),
  isActive: z.boolean().nullable().optional(),
})

const issueTypeSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(1_000).nullable().optional(),
  isActive: z.boolean().nullable().optional(),
  subtypes: z.array(subtypeSchema).max(1_000).nullable().optional(),
})

const issueTypesPageSchema = z.object({
  pagination: z
    .object({
      offset: z.number().int().nonnegative().optional(),
      totalResults: z.number().int().nonnegative().optional(),
    })
    .optional(),
  results: z.array(issueTypeSchema).max(1_000).optional(),
})

type IssueTypesPage = z.infer<typeof issueTypesPageSchema>

function projectIdFrom(args: ExecuteServerSelectorArgs): string {
  const projectId = args.context.projectId
  if (!projectId) throw new SelectorContextUnavailableError()
  try {
    return toFormaProjectId(projectId)
  } catch {
    throw new SelectorContextUnavailableError()
  }
}

function parseOffset(cursor: string | undefined): number {
  if (!cursor) return 0
  const offset = Number(cursor)
  if (!Number.isSafeInteger(offset) || offset < 0) throw new SelectorContextUnavailableError()
  return offset
}

async function fetchIssueTypes(
  args: ExecuteServerSelectorArgs,
  offset: number
): Promise<IssueTypesPage> {
  if (!args.credential) throw new SelectorConnectionUnavailableError()
  const accessToken = await resolveSelectorOAuthAccessToken({
    credential: args.credential,
    serviceId: 'autodesk',
    protectedValues: args.protectedValues,
    recordCredentialUse: args.recordCredentialUse,
  })
  const url = new URL(
    autodeskApiUrl(
      `/construction/issues/v1/projects/${encodeURIComponent(projectIdFrom(args))}/issue-types`
    )
  )
  url.searchParams.set('include', 'subtypes')
  url.searchParams.set('filter[isActive]', 'true')
  url.searchParams.set('limit', String(PAGE_SIZE))
  url.searchParams.set('offset', String(offset))
  const parsed = issueTypesPageSchema.safeParse(
    await fetchProviderJson<unknown>(url, {
      headers: autodeskHeaders({ accessToken, regionHeader: false }),
      signal: args.signal,
    })
  )
  if (!parsed.success) throw new SelectorOptionsUnavailableError()
  return parsed.data
}

/**
 * One option per active subtype, labelled "Type › Subtype". The Issues API calls the ACC UI's
 * issue categories "types" and its issue types "subtypes"; creating an issue takes a subtype ID.
 */
function subtypeOptions(page: IssueTypesPage) {
  return (page.results ?? []).flatMap((issueType) =>
    (issueType.subtypes ?? [])
      .filter((subtype) => subtype.isActive !== false)
      .map((subtype) => {
        const typeTitle = issueType.title?.trim() || issueType.id
        const subtypeTitle = subtype.title?.trim() || subtype.id
        return { id: subtype.id, label: `${typeTitle} › ${subtypeTitle}` }
      })
  )
}

function nextPageOffset(page: IssueTypesPage, offset: number): number | undefined {
  const count = page.results?.length ?? 0
  const total = page.pagination?.totalResults
  if (count === 0 || total === undefined) return undefined
  const next = offset + count
  return next < total ? next : undefined
}

async function executeIssueTypes(args: ExecuteServerSelectorArgs) {
  if (args.request.kind === 'detail') {
    const id = args.request.id.trim()
    let offset: number | undefined = 0
    for (let pageIndex = 0; pageIndex < MAX_DETAIL_PAGES && offset !== undefined; pageIndex++) {
      const page = await fetchIssueTypes(args, offset)
      const match = subtypeOptions(page).find((option) => option.id === id)
      if (match) return detailSelectorResult(match)
      offset = nextPageOffset(page, offset)
    }
    return detailSelectorResult(null)
  }
  const request = requireListRequest(args.selectorKey, args.request)
  const offset = parseOffset(request.cursor)
  const page = await fetchIssueTypes(args, offset)
  const next = nextPageOffset(page, offset)
  return listSelectorResult(subtypeOptions(page), next === undefined ? undefined : String(next))
}

const credential = { kind: 'stored', field: 'oauthCredential', serviceIds: ['autodesk'] } as const

export const autodeskFormaSelectorAttachments = {
  'autodesk.issueTypes': { credential, destination: 'fixed', execute: executeIssueTypes },
} satisfies ServerSelectorAttachmentMap<AutodeskFormaSelectorKey>
