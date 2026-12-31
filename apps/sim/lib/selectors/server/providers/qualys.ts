import { truncate } from '@sim/utils/string'
import type { QualysCredential } from '@/lib/internal/qualys/client'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { getQualysPmJob, listQualysPmJobs } from '@/lib/internal/qualys/pm'
import { pathId } from '@/lib/internal/qualys/values'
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
  requireListRequest,
  type ServerSelectorAttachmentMap,
} from '@/lib/selectors/server/types'
import type { SafeSelectorOption } from '@/lib/selectors/types'
import { findQualysPlatform } from '@/tools/qualys/platforms'

type QualysSelectorKey = Extract<ServerSelectorKey, 'qualys.jobs'>

const PAGE_SIZE = 50
/** Patch Management jobs exist per platform; the picker lists Windows jobs, then Linux jobs. */
const JOB_PLATFORMS = ['Windows', 'Linux'] as const
const credential = { kind: 'stored', field: 'oauthCredential', serviceIds: ['qualys'] } as const

async function prepareQualysDestination(
  args: ExecuteServerSelectorArgs
): Promise<QualysCredential> {
  const bundle = await resolveSelectorCredentialBundle({
    credential: args.credential,
    protectedValues: args.protectedValues,
  })
  if (!bundle.domain || !findQualysPlatform(bundle.domain)) {
    throw new SelectorConnectionUnavailableError()
  }
  return { accessToken: bundle.accessToken, domain: bundle.domain }
}

async function callQualys<T>(args: ExecuteServerSelectorArgs, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (args.signal?.aborted) throw error
    if (error instanceof QualysOperationError) throw selectorProviderStatusError(error.status)
    throw new SelectorOptionsUnavailableError()
  }
}

function jobOption(job: {
  id: string | null
  name: string | null
  platform: string | null
}): SafeSelectorOption | null {
  if (!job.id) return null
  const name = job.name?.trim() || job.id
  return { id: job.id, label: truncate(job.platform ? `${name} (${job.platform})` : name, 200) }
}

/** A saved job ID that could not name a job is bad context, not a Qualys outage. */
function savedJobId(value: string): string {
  try {
    return pathId(value, 'Job ID')
  } catch {
    throw new SelectorContextUnavailableError()
  }
}

/** `<platform index>:<page number>`, starting at Windows page 0. */
function parseCursor(cursor: string | undefined): { platformIndex: number; pageNumber: number } {
  if (!cursor) return { platformIndex: 0, pageNumber: 0 }
  const match = /^([01]):(\d{1,6})$/.exec(cursor)
  if (!match) throw new SelectorContextUnavailableError()
  return { platformIndex: Number(match[1]), pageNumber: Number(match[2]) }
}

export const qualysSelectorAttachments = {
  'qualys.jobs': definePreparedSelectorAttachment({
    credential,
    integrationBlockTypes: ['qualys'],
    destination: { kind: 'credential-bound', prepare: prepareQualysDestination },
    execute: async (args, destination) => {
      if (args.request.kind === 'detail') {
        const jobId = savedJobId(args.request.id)
        const found = await callQualys(args, () =>
          getQualysPmJob(destination, jobId, args.signal).catch((error: unknown) => {
            if (error instanceof QualysOperationError && error.status === 404) return null
            throw error
          })
        )
        return detailSelectorResult(found ? jobOption(found.job) : null)
      }
      const request = requireListRequest(args.selectorKey, args.request)
      const { platformIndex, pageNumber } = parseCursor(request.cursor)
      const platform = JOB_PLATFORMS[platformIndex] ?? 'Windows'
      const { jobs } = await callQualys(args, () =>
        listQualysPmJobs(destination, { platform, pageNumber, pageSize: PAGE_SIZE }, args.signal)
      )
      const options = jobs.map(jobOption).filter((option) => option !== null)
      const nextCursor =
        jobs.length === PAGE_SIZE
          ? `${platformIndex}:${pageNumber + 1}`
          : platformIndex + 1 < JOB_PLATFORMS.length
            ? `${platformIndex + 1}:0`
            : undefined
      return listSelectorResult(options, nextCursor)
    },
  }),
} satisfies ServerSelectorAttachmentMap<QualysSelectorKey>
