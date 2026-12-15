import { toBooleanFromInput } from '@sim/utils/coerce'
import { z } from 'zod'
import { QUALYS_PLATFORMS } from '@/tools/qualys/platforms'

const platformIds = QUALYS_PLATFORMS.map((platform) => platform.id) as [string, ...string[]]

const credentialSchema = z.object({
  accessToken: z.string().min(1, 'Connect a Qualys credential before running this operation'),
  domain: z.enum(platformIds, { message: 'The Qualys credential names an unknown platform' }),
})

const requiredText = (label: string) => z.string().trim().min(1, `${label} is required`)
const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined))
/** Block inputs and model tool calls send numbers and flags as text as often as natively. */
const flag = z.preprocess((value) => toBooleanFromInput(value) ?? value, z.boolean()).optional()
/** A list a block's table or a model may send as JSON text, or as comma-separated text. */
const listInput = (value: unknown) => {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return value
    }
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}
const jsonInput = (value: unknown) => {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}
const pageNumber = z.coerce.number().int().min(0, 'pageNumber must be 0 or more').optional()
const pageSize = (max: number) =>
  z.coerce
    .number()
    .int()
    .min(1, 'pageSize must be at least 1')
    .max(max, `pageSize must be at most ${max}`)
    .optional()
/** Patch Management platform names are case-sensitive; a model often sends `windows` or `linux`. */
const PM_PLATFORM_NAMES: Readonly<Record<string, string>> = { windows: 'Windows', linux: 'Linux' }
const pmPlatform = z.preprocess(
  (value) =>
    typeof value === 'string' ? (PM_PLATFORM_NAMES[value.trim().toLowerCase()] ?? value) : value,
  z.enum(['Windows', 'Linux'], { message: 'platform must be Windows or Linux' })
)
const tagMatch = z.enum(['any', 'all']).optional()
const truncationLimit = z.coerce
  .number()
  .int()
  .min(1, 'truncationLimit must be at least 1')
  .max(1000, 'truncationLimit must be at most 1000')
  .optional()
/** An agent may send an ID as a number or a list as an array; Qualys takes comma-separated text. */
const asText = (value: unknown) =>
  typeof value === 'number' ? String(value) : Array.isArray(value) ? value.join(',') : value
/** Comma-separated numbers and ranges, as the `/api/` host filters take them (`1-3,5`). */
const idRanges = (label: string) =>
  z.preprocess(
    asText,
    z
      .string()
      .trim()
      .regex(/^\d+(-\d+)?(,\s*\d+(-\d+)?)*$/, `${label} must be numbers or ranges, comma separated`)
      .transform((value) => value.replace(/\s+/g, ''))
  )
const numericId = (label: string) =>
  z.preprocess(
    asText,
    z
      .string()
      .trim()
      .regex(/^\d{1,20}$/, `${label} must be a number`)
  )
const vmdrDate = z
  .string()
  .trim()
  .regex(
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z)?$/,
    'Dates must be YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ (UTC)'
  )
  .optional()
const assetFilters = z
  .preprocess(
    jsonInput,
    z
      .array(
        z.object({
          field: requiredText('Filter field'),
          operator: requiredText('Filter operator'),
          value: z.union([z.string(), z.number(), z.boolean()]).transform(String),
        })
      )
      .max(50, 'At most 50 filters')
  )
  .optional()

const listJobs = credentialSchema.extend({
  operation: z.literal('qualys_pm_list_jobs'),
  platform: pmPlatform.default('Windows'),
  filter: optionalText,
  pageNumber,
  pageSize: pageSize(1000),
})

const getJob = credentialSchema.extend({
  operation: z.literal('qualys_pm_get_job'),
  jobId: requiredText('Job ID'),
})

const listJobRuns = credentialSchema.extend({
  operation: z.literal('qualys_pm_list_job_runs'),
  jobId: requiredText('Job ID'),
})

const getJobResults = credentialSchema.extend({
  operation: z.literal('qualys_pm_get_job_results'),
  jobId: requiredText('Job ID'),
  jobInstanceId: z.coerce.number().int().min(0).optional(),
  filter: optionalText,
  sort: optionalText,
  pageNumber,
  pageSize: pageSize(1000),
})

const createJobProgressReport = credentialSchema.extend({
  operation: z.literal('qualys_pm_create_job_progress_report'),
  jobId: requiredText('Job ID'),
  jobInstanceId: z.coerce.number().int().min(0).optional(),
  includeActionReport: flag,
})

const listReports = credentialSchema.extend({
  operation: z.literal('qualys_pm_list_reports'),
  limit: z.coerce.number().int().min(1).max(100, 'limit must be at most 100').optional(),
})

const downloadReport = credentialSchema.extend({
  operation: z.literal('qualys_pm_download_report'),
  reportId: requiredText('Report ID'),
})

const getPatches = credentialSchema.extend({
  operation: z.literal('qualys_pm_get_patches'),
  patchIds: z.preprocess(
    listInput,
    z
      .array(requiredText('Patch ID'))
      .min(1, 'Give at least one patch ID')
      .max(500, 'At most 500 patch IDs per call')
  ),
  platform: pmPlatform.optional(),
})

const pmListQuery = {
  platform: pmPlatform.optional(),
  query: optionalText,
  havingQuery: optionalText,
  sort: optionalText,
  pageNumber,
  pageSize: pageSize(1000),
}

const listAssets = credentialSchema.extend({
  operation: z.literal('qualys_pm_list_assets'),
  ...pmListQuery,
})

const listPatches = credentialSchema.extend({
  operation: z.literal('qualys_pm_list_patches'),
  ...pmListQuery,
})

const getRemediationInsights = credentialSchema.extend({
  operation: z.literal('qualys_pm_get_remediation_insights'),
  pairs: z.preprocess(
    jsonInput,
    z
      .array(
        z.object({
          assetId: z.coerce.number().int().positive('assetId must be the numeric host asset ID'),
          qid: z.coerce.number().int().positive('qid must be a number'),
        })
      )
      .min(1, 'Give at least one device and QID pair')
      .max(100, 'At most 100 pairs per call')
  ),
})

const listMitigationJobs = credentialSchema.extend({
  operation: z.literal('qualys_mtg_list_jobs'),
  platform: pmPlatform.default('Windows'),
  filter: optionalText,
  sort: optionalText,
  pageNumber,
  pageSize: pageSize(1000),
})

const getMitigationJobResults = credentialSchema.extend({
  operation: z.literal('qualys_mtg_get_job_results'),
  jobId: requiredText('Job ID'),
  query: optionalText,
  sort: optionalText,
  pageNumber,
  pageSize: pageSize(1000),
})

const listHostDetections = credentialSchema.extend({
  operation: z.literal('qualys_list_host_detections'),
  qids: idRanges('qids').optional(),
  severities: idRanges('severities').optional(),
  status: optionalText,
  detectionUpdatedSince: vmdrDate,
  osPattern: optionalText,
  hostIds: idRanges('hostIds').optional(),
  idMin: numericId('idMin').optional(),
  tagNames: optionalText,
  tagMatch,
  includeResults: flag,
  truncationLimit,
})

const listHosts = credentialSchema.extend({
  operation: z.literal('qualys_list_hosts'),
  hostIds: idRanges('hostIds').optional(),
  idMin: numericId('idMin').optional(),
  osPattern: optionalText,
  tagNames: optionalText,
  tagMatch,
  truncationLimit,
})

const getKbVulnerabilities = credentialSchema.extend({
  operation: z.literal('qualys_get_kb_vulnerabilities'),
  qids: idRanges('qids'),
  details: z.enum(['Basic', 'All']).optional(),
})

const getCveScores = credentialSchema.extend({
  operation: z.literal('qualys_get_cve_scores'),
  cves: z.preprocess(
    asText,
    z
      .string()
      .trim()
      .regex(
        /^CVE-\d{4}-\d{4,}(,\s*CVE-\d{4}-\d{4,})*$/i,
        'cves must be CVE IDs such as CVE-2021-44228, comma separated'
      )
      .transform((value) => value.replace(/\s+/g, '').toUpperCase())
  ),
  details: z.enum(['Basic', 'All']).optional(),
})

const searchAssets = credentialSchema.extend({
  operation: z.literal('qualys_search_assets'),
  filters: assetFilters,
  filterOperation: z.enum(['AND', 'OR']).optional(),
  pageSize: pageSize(300),
  lastSeenAssetId: numericId('lastSeenAssetId').optional(),
  includeSoftware: flag,
})

const countAssets = credentialSchema.extend({
  operation: z.literal('qualys_count_assets'),
  filters: assetFilters,
  filterOperation: z.enum(['AND', 'OR']).optional(),
})

const getAsset = credentialSchema.extend({
  operation: z.literal('qualys_get_asset'),
  assetId: numericId('Asset ID'),
  includeSoftware: flag,
})

/** Every Qualys operation's input, keyed by the tool id the executor passes as `operation`. */
export const qualysOperationInputSchema = z.discriminatedUnion('operation', [
  listJobs,
  getJob,
  listJobRuns,
  getJobResults,
  createJobProgressReport,
  listReports,
  downloadReport,
  getPatches,
  listAssets,
  listPatches,
  getRemediationInsights,
  listMitigationJobs,
  getMitigationJobResults,
  listHostDetections,
  listHosts,
  getKbVulnerabilities,
  getCveScores,
  searchAssets,
  countAssets,
  getAsset,
])

export type QualysOperationInput = z.infer<typeof qualysOperationInputSchema>
