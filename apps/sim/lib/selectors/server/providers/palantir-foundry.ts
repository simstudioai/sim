import { truncate } from '@sim/utils/string'
import { z } from 'zod'
import { secureFetchWithValidation } from '@/lib/core/security/input-validation.server'
import type { ServerSelectorKey } from '@/lib/selectors/manifest'
import {
  SelectorConnectionUnavailableError,
  SelectorContextUnavailableError,
  SelectorOptionsUnavailableError,
} from '@/lib/selectors/server/errors'
import { resolveSelectorCredentialBundle } from '@/lib/selectors/server/providers/credential-bundle'
import { selectorProviderStatusError } from '@/lib/selectors/server/providers/http'
import {
  definePreparedSelectorAttachment,
  detailSelectorResult,
  type ExecuteServerSelectorArgs,
  listSelectorResult,
  type ServerSelectorAttachmentMap,
} from '@/lib/selectors/server/types'
import type { SafeSelectorOption } from '@/lib/selectors/types'
import { foundryUrl, objectTypePath, ontologyPath, segment } from '@/tools/palantir_foundry/utils'

type FoundrySelectorKey = Extract<ServerSelectorKey, `foundry.${string}`>

/** Each object type carries all of its properties, so pages stay small. */
const PAGE_SIZE = 100

interface FoundryDestination {
  accessToken: string
  instanceUrl: string
}

const resourceSchema = z.object({ apiName: z.string().min(1), displayName: z.string().optional() })
const pageSchema = z.object({
  data: z.array(resourceSchema),
  nextPageToken: z.string().nullish(),
})

async function prepareDestination(args: ExecuteServerSelectorArgs): Promise<FoundryDestination> {
  const { accessToken, instanceUrl } = await resolveSelectorCredentialBundle({
    credential: args.credential,
    protectedValues: args.protectedValues,
  })
  if (!instanceUrl) throw new SelectorConnectionUnavailableError()
  return { accessToken, instanceUrl }
}

async function fetchFoundry(
  args: ExecuteServerSelectorArgs,
  destination: FoundryDestination,
  url: string
): Promise<unknown> {
  let response: Awaited<ReturnType<typeof secureFetchWithValidation>>
  try {
    response = await secureFetchWithValidation(url, {
      profile: 'configuredEndpoint',
      method: 'GET',
      headers: { Authorization: `Bearer ${destination.accessToken}`, Accept: 'application/json' },
      maxRedirects: 0,
      maxResponseBytes: 10 * 1024 * 1024,
      timeout: 15_000,
      signal: args.signal,
      logUrlValidationDetails: false,
    })
  } catch (error) {
    if (args.signal?.aborted) throw error
    throw new SelectorOptionsUnavailableError()
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (args.request.kind === 'detail' && response.status === 404) return null
    throw selectorProviderStatusError(response.status)
  }
  try {
    return await response.json()
  } catch (error) {
    if (args.signal?.aborted) throw error
    throw new SelectorOptionsUnavailableError()
  }
}

function option({ apiName, displayName }: z.infer<typeof resourceSchema>): SafeSelectorOption {
  return { id: apiName, label: truncate(displayName?.trim() || apiName, 200) }
}

/** Serves one Foundry collection: its pages for a list, or a single member by API name. */
function collection(path: (context: ExecuteServerSelectorArgs['context']) => string, paged = true) {
  return definePreparedSelectorAttachment({
    credential: { kind: 'stored', field: 'oauthCredential', serviceIds: ['palantir-foundry'] },
    destination: { kind: 'credential-bound', prepare: prepareDestination },
    execute: async (args, destination) => {
      const { request } = args
      let url: string
      try {
        const base = path(args.context)
        url =
          request.kind === 'detail'
            ? foundryUrl(destination.instanceUrl, `${base}/${segment(request.id, 'id')}`)
            : foundryUrl(
                destination.instanceUrl,
                base,
                paged ? { pageSize: PAGE_SIZE, pageToken: request.cursor } : {}
              )
      } catch {
        throw new SelectorContextUnavailableError()
      }
      const body = await fetchFoundry(args, destination, url)
      if (request.kind === 'detail') {
        if (body === null) return detailSelectorResult(null)
        const parsed = resourceSchema.safeParse(body)
        if (!parsed.success) throw new SelectorOptionsUnavailableError()
        return detailSelectorResult(option(parsed.data))
      }
      const parsed = pageSchema.safeParse(body)
      if (!parsed.success) throw new SelectorOptionsUnavailableError()
      return listSelectorResult(
        parsed.data.data.map(option),
        paged ? parsed.data.nextPageToken || undefined : undefined
      )
    },
  })
}

export const palantirFoundrySelectorAttachments = {
  'foundry.ontologies': collection(() => '/ontologies', false),
  'foundry.objectTypes': collection(
    ({ ontology = '' }) => `${ontologyPath({ ontology })}/objectTypes`
  ),
  'foundry.actionTypes': collection(
    ({ ontology = '' }) => `${ontologyPath({ ontology })}/actionTypes`
  ),
  'foundry.queryTypes': collection(
    ({ ontology = '' }) => `${ontologyPath({ ontology })}/queryTypes`
  ),
  'foundry.linkTypes': collection(
    ({ ontology = '', objectType = '' }) =>
      `${objectTypePath({ ontology, objectType })}/outgoingLinkTypes`
  ),
} satisfies ServerSelectorAttachmentMap<FoundrySelectorKey>
