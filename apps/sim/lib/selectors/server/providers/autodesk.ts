import { z } from 'zod'
import type { ServerSelectorKey } from '@/lib/selectors/manifest'
import { resolveSelectorOAuthAccessToken } from '@/lib/selectors/server/credentials'
import {
  SelectorConnectionUnavailableError,
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import {
  fetchProviderJsonWithStatus,
  selectorProviderStatusError,
} from '@/lib/selectors/server/providers/http'
import {
  detailSelectorResult,
  type ExecuteServerSelectorArgs,
  listSelectorResult,
  requireListRequest,
  type ServerSelectorAttachmentMap,
} from '@/lib/selectors/server/types'
import type { SafeSelectorOption } from '@/lib/selectors/types'
import {
  autodeskApiUrl,
  autodeskHeaders,
  ensureDataManagementProjectId,
} from '@/tools/autodesk/shared'

type AutodeskSelectorKey = Extract<
  ServerSelectorKey,
  'autodesk.hubs' | 'autodesk.projects' | 'autodesk.folders'
>

const MAX_PAGE_ITEMS = 1_000
/** Data Management's largest `page[limit]`. */
const PROJECT_PAGE_SIZE = 200
const MAX_TEXT = 1_000

const textSchema = z.string().max(MAX_TEXT).nullable().optional()

const hubSchema = z.object({
  id: z.string().min(1).max(MAX_TEXT),
  attributes: z
    .object({
      name: textSchema,
      region: textSchema,
      extension: z.object({ type: textSchema }).nullable().optional(),
    })
    .nullable()
    .optional(),
})

const projectSchema = z.object({
  id: z.string().min(1).max(MAX_TEXT),
  attributes: z
    .object({
      name: textSchema,
      extension: z
        .object({ data: z.object({ projectType: textSchema }).nullable().optional() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
})

const folderSchema = z.object({
  id: z.string().min(1).max(MAX_TEXT),
  attributes: z
    .object({
      name: textSchema,
      hidden: z.boolean().nullable().optional(),
      extension: z
        .object({ data: z.object({ folderType: textSchema }).nullable().optional() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
})

function listSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    data: z.array(item).max(MAX_PAGE_ITEMS),
    links: z.object({ next: z.object({ href: z.string() }).nullable().optional() }).optional(),
  })
}

function detailSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({ data: item })
}

function hubOption(hub: z.infer<typeof hubSchema>): SafeSelectorOption {
  const region = hub.attributes?.region ?? null
  return {
    id: hub.id,
    label: hub.attributes?.name?.trim() || hub.id,
    meta: { region, hubType: hub.attributes?.extension?.type ?? null },
  }
}

function projectOption(project: z.infer<typeof projectSchema>): SafeSelectorOption {
  return {
    id: project.id,
    label: project.attributes?.name?.trim() || project.id,
    meta: { projectType: project.attributes?.extension?.data?.projectType ?? null },
  }
}

function folderOption(folder: z.infer<typeof folderSchema>): SafeSelectorOption {
  return {
    id: folder.id,
    label: folder.attributes?.name?.trim() || folder.id,
    meta: { folderType: folder.attributes?.extension?.data?.folderType ?? null },
  }
}

async function autodeskSelectorHeaders(
  args: ExecuteServerSelectorArgs
): Promise<Record<string, string>> {
  if (!args.credential) throw new SelectorConnectionUnavailableError()
  const token = await resolveSelectorOAuthAccessToken({
    credential: args.credential,
    serviceId: 'autodesk',
    protectedValues: args.protectedValues,
    recordCredentialUse: args.recordCredentialUse,
  })
  return autodeskHeaders({ accessToken: token, regionHeader: false })
}

/** A hub or project ID from selector context, in Data Management form. */
function contextId(value: string | undefined): string {
  if (!value) throw new SelectorContextUnavailableError()
  try {
    return encodeURIComponent(ensureDataManagementProjectId(value))
  } catch {
    throw new SelectorContextUnavailableError()
  }
}

function folderSegment(value: string): string {
  const id = value.trim()
  if (!id || id.length > MAX_TEXT || id === '.' || id === '..') {
    throw new SelectorContextUnavailableError()
  }
  return encodeURIComponent(id)
}

function parsePageNumber(cursor: string | undefined): number {
  if (!cursor) return 0
  const page = Number(cursor)
  if (!Number.isSafeInteger(page) || page < 0) throw new SelectorContextUnavailableError()
  return page
}

async function fetchList<T extends z.ZodTypeAny>(
  args: ExecuteServerSelectorArgs,
  url: string,
  schema: T
): Promise<z.infer<T>> {
  const result = await fetchProviderJsonWithStatus<unknown>(url, {
    headers: await autodeskSelectorHeaders(args),
    signal: args.signal,
  })
  if (!result.ok) throw selectorProviderStatusError(result.status)
  const parsed = schema.safeParse(result.data)
  if (!parsed.success) throw new SelectorOptionsUnavailableError()
  return parsed.data
}

async function fetchDetail<T extends z.ZodTypeAny>(
  args: ExecuteServerSelectorArgs,
  url: string,
  schema: T
): Promise<z.infer<T> | null> {
  const result = await fetchProviderJsonWithStatus<unknown>(
    url,
    { headers: await autodeskSelectorHeaders(args), signal: args.signal },
    { passthroughStatuses: [404] }
  )
  if (!result.ok) {
    if (result.status === 404) return null
    throw selectorProviderStatusError(result.status)
  }
  const parsed = schema.safeParse(result.data)
  if (!parsed.success) throw new SelectorOptionsUnavailableError()
  return parsed.data
}

async function executeHubs(args: ExecuteServerSelectorArgs) {
  if (args.request.kind === 'detail') {
    const body = await fetchDetail(
      args,
      autodeskApiUrl(`/project/v1/hubs/${contextId(args.request.id)}`),
      detailSchema(hubSchema)
    )
    return detailSelectorResult(body ? hubOption(body.data) : null)
  }
  requireListRequest(args.selectorKey, args.request)
  const body = await fetchList(args, autodeskApiUrl('/project/v1/hubs'), listSchema(hubSchema))
  return listSelectorResult(body.data.map(hubOption))
}

async function executeProjects(args: ExecuteServerSelectorArgs) {
  const hubPath = `/project/v1/hubs/${contextId(args.context.hubId)}/projects`
  if (args.request.kind === 'detail') {
    const body = await fetchDetail(
      args,
      autodeskApiUrl(`${hubPath}/${contextId(args.request.id)}`),
      detailSchema(projectSchema)
    )
    return detailSelectorResult(body ? projectOption(body.data) : null)
  }
  const request = requireListRequest(args.selectorKey, args.request)
  const page = parsePageNumber(request.cursor)
  const url = new URL(autodeskApiUrl(hubPath))
  url.searchParams.set('page[number]', String(page))
  url.searchParams.set('page[limit]', String(PROJECT_PAGE_SIZE))
  const body = await fetchList(args, url.toString(), listSchema(projectSchema))
  return listSelectorResult(
    body.data.map(projectOption),
    body.links?.next?.href ? String(page + 1) : undefined
  )
}

/** Top folders of a project; a detail lookup reads any folder, so a saved subfolder ID still resolves. */
async function executeFolders(args: ExecuteServerSelectorArgs) {
  const projectId = contextId(args.context.projectId)
  if (args.request.kind === 'detail') {
    const body = await fetchDetail(
      args,
      autodeskApiUrl(`/data/v1/projects/${projectId}/folders/${folderSegment(args.request.id)}`),
      detailSchema(folderSchema)
    )
    return detailSelectorResult(body ? folderOption(body.data) : null)
  }
  requireListRequest(args.selectorKey, args.request)
  const body = await fetchList(
    args,
    autodeskApiUrl(
      `/project/v1/hubs/${contextId(args.context.hubId)}/projects/${projectId}/topFolders`
    ),
    listSchema(folderSchema)
  )
  return listSelectorResult(
    body.data.filter((folder) => folder.attributes?.hidden !== true).map(folderOption)
  )
}

const credential = { kind: 'stored', field: 'oauthCredential', serviceIds: ['autodesk'] } as const

/**
 * Every block whose picker (or trigger field) uses each key. Named here because the Autodesk blocks
 * are previews, absent from the integration catalog the gate otherwise derives them from.
 */
const hubAndProjectBlockTypes = ['autodesk_docs', 'autodesk_forma'] as const
const folderBlockTypes = ['autodesk_docs'] as const

export const autodeskSelectorAttachments = {
  'autodesk.hubs': {
    credential,
    integrationBlockTypes: hubAndProjectBlockTypes,
    destination: 'fixed',
    execute: executeHubs,
  },
  'autodesk.projects': {
    credential,
    integrationBlockTypes: hubAndProjectBlockTypes,
    destination: 'fixed',
    execute: executeProjects,
  },
  'autodesk.folders': {
    credential,
    integrationBlockTypes: folderBlockTypes,
    destination: 'fixed',
    execute: executeFolders,
  },
} satisfies ServerSelectorAttachmentMap<AutodeskSelectorKey>
