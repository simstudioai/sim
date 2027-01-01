import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import type {
  PowerBIDataset,
  PowerBIDatasource,
  PowerBIParameter,
  PowerBIQueryError,
  PowerBIRefresh,
  PowerBIRefreshDetails,
  PowerBIRefreshSchedule,
  PowerBIReport,
  PowerBIReportPage,
  PowerBIWorkspace,
  PowerBIWorkspaceUser,
} from '@/tools/powerbi/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const MAX_POWERBI_RESPONSE_BYTES = 20 * 1024 * 1024

export const POWERBI_ACCESS_TOKEN_PARAM = {
  type: 'string',
  required: true,
  visibility: 'hidden',
  description: 'Power BI OAuth access token',
} as const

export const POWERBI_GROUP_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Power BI workspace ID',
} as const

export const POWERBI_DATASET_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Power BI semantic model ID (dataset ID in the REST API)',
} as const

export const POWERBI_REPORT_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Power BI report ID',
} as const

export const POWERBI_REFRESH_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description:
    'Refresh ID: the requestId returned by Refresh Semantic Model or listed in Get Refresh History',
} as const

export function powerBIUrl(
  pathSegments: readonly string[],
  query: Readonly<Record<string, string | number | undefined>> = {}
): string {
  const path = pathSegments.map((segment) => safeUrlPathSegment(segment, 'Power BI path segment'))
  const url = new URL(`https://api.powerbi.com/v1.0/myorg/${path.join('/')}`)
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, String(value))
  }
  return url.toString()
}

export function powerBIHeaders(accessToken: string): Record<string, string> {
  if (!accessToken?.trim()) throw new Error('Power BI access token is required')
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

export async function readPowerBIJson<T = unknown>(
  response: Response,
  signal?: AbortSignal
): Promise<T> {
  return readResponseJsonWithLimit<T>(response, {
    maxBytes: MAX_POWERBI_RESPONSE_BYTES,
    label: 'Power BI response',
    signal,
  })
}

/** A whole-number param, given as a number or numeric text, or undefined when left out or blank. */
export function powerBIInteger(value: unknown, name: string, minimum: number): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isInteger(number) || number < minimum || number > 2_147_483_647) {
    throw new Error(`${name} must be an integer between ${minimum} and 2147483647`)
  }
  return number
}

/** Matches a documented enum value case-insensitively and returns its documented spelling. */
export function powerBIEnum(
  value: string | undefined,
  allowed: readonly string[],
  name: string
): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const match = allowed.find((option) => option.toLowerCase() === trimmed.toLowerCase())
  if (!match) throw new Error(`${name} must be one of ${allowed.join(', ')}`)
  return match
}

/**
 * Accepts an array or comma- or newline-separated text, dropping blank entries; undefined when
 * nothing is left.
 */
export function powerBIList(value: unknown): string[] | undefined {
  const entries = Array.isArray(value)
    ? value.map(String)
    : typeof value === 'string'
      ? value.split(/[\n,]/)
      : []
  const trimmed = entries.map((entry) => entry.trim()).filter(Boolean)
  return trimmed.length > 0 ? trimmed : undefined
}

/** Discards a response body Power BI sends no content in, and returns the tool's output. */
export async function discardPowerBIBody<T>(
  response: Response,
  output: T
): Promise<{ success: true; output: T }> {
  await response.body?.cancel().catch(() => undefined)
  return { success: true, output }
}

export function powerBIRecord(value: unknown, name: string): Record<string, unknown> {
  if (!isRecordLike(value)) throw new Error(`Power BI returned an invalid ${name}`)
  return value
}

export function powerBIOptionalArray(value: unknown, name: string): unknown[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error(`Power BI returned an invalid ${name}`)
  return value
}

export function powerBICollection(value: unknown): unknown[] {
  const data = powerBIRecord(value, 'collection')
  if (!Array.isArray(data.value)) throw new Error('Power BI returned an invalid collection value')
  return data.value
}

function powerBIResourceString(value: unknown, resource: string, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid Power BI ${resource} response: ${field} must be a non-empty string`)
  }
  return value
}

export function projectPowerBIWorkspace(value: unknown): PowerBIWorkspace {
  const data = powerBIRecord(value, 'workspace')
  return {
    id: powerBIResourceString(data.id, 'workspace', 'id'),
    name: powerBIResourceString(data.name, 'workspace', 'name'),
    isReadOnly: toBooleanOrNull(data.isReadOnly),
    isOnDedicatedCapacity: toBooleanOrNull(data.isOnDedicatedCapacity),
    capacityId: toStringOrNull(data.capacityId),
    defaultDatasetStorageFormat: toStringOrNull(data.defaultDatasetStorageFormat),
    dataflowStorageId: toStringOrNull(data.dataflowStorageId),
  }
}

export function projectPowerBIReport(value: unknown): PowerBIReport {
  const data = powerBIRecord(value, 'report')
  return {
    id: powerBIResourceString(data.id, 'report', 'id'),
    name: powerBIResourceString(data.name, 'report', 'name'),
    datasetId: toStringOrNull(data.datasetId),
    reportType: toStringOrNull(data.reportType),
    webUrl: toStringOrNull(data.webUrl),
    embedUrl: toStringOrNull(data.embedUrl),
    description: toStringOrNull(data.description),
    format: toStringOrNull(data.format),
    isOwnedByMe: toBooleanOrNull(data.isOwnedByMe),
    appId: toStringOrNull(data.appId),
    originalReportId: toStringOrNull(data.originalReportId),
  }
}

export function projectPowerBIDataset(value: unknown): PowerBIDataset {
  const data = powerBIRecord(value, 'semantic model')
  return {
    id: powerBIResourceString(data.id, 'semantic model', 'id'),
    name: powerBIResourceString(data.name, 'semantic model', 'name'),
    createdDate: toStringOrNull(data.createdDate),
    description: toStringOrNull(data.description),
    targetStorageMode: toStringOrNull(data.targetStorageMode),
    configuredBy: toStringOrNull(data.configuredBy),
    isRefreshable: toBooleanOrNull(data.isRefreshable),
    isEffectiveIdentityRequired: toBooleanOrNull(data.isEffectiveIdentityRequired),
    isEffectiveIdentityRolesRequired: toBooleanOrNull(data.isEffectiveIdentityRolesRequired),
    isOnPremGatewayRequired: toBooleanOrNull(data.isOnPremGatewayRequired),
    addRowsAPIEnabled: toBooleanOrNull(data.addRowsAPIEnabled),
    webUrl: toStringOrNull(data.webUrl),
    isInPlaceSharingEnabled: toBooleanOrNull(data.isInPlaceSharingEnabled),
    createReportEmbedURL: toStringOrNull(data.createReportEmbedURL),
    qnaEmbedURL: toStringOrNull(data.qnaEmbedURL),
    contentProviderType: toStringOrNull(data.ContentProviderType),
  }
}

function projectRefreshAttempts(value: unknown): PowerBIRefresh['refreshAttempts'] {
  return powerBIOptionalArray(value, 'refresh attempt list').map((entry) => {
    const attempt = powerBIRecord(entry, 'refresh attempt')
    return {
      attemptId: toNumberOrNull(attempt.attemptId),
      type: toStringOrNull(attempt.type),
      startTime: toStringOrNull(attempt.startTime),
      endTime: toStringOrNull(attempt.endTime),
      serviceExceptionJson: toStringOrNull(attempt.serviceExceptionJson),
    }
  })
}

export function projectPowerBIRefresh(value: unknown): PowerBIRefresh {
  const data = powerBIRecord(value, 'refresh history entry')
  return {
    requestId: toStringOrNull(data.requestId),
    refreshType: toStringOrNull(data.refreshType),
    status: toStringOrNull(data.status),
    extendedStatus: toStringOrNull(data.extendedStatus),
    startTime: toStringOrNull(data.startTime),
    endTime: toStringOrNull(data.endTime),
    serviceExceptionJson: toStringOrNull(data.serviceExceptionJson),
    refreshAttempts: projectRefreshAttempts(data.refreshAttempts),
  }
}

export function projectPowerBIRefreshDetails(value: unknown): PowerBIRefreshDetails {
  const data = powerBIRecord(value, 'refresh details')
  return {
    startTime: toStringOrNull(data.startTime),
    endTime: toStringOrNull(data.endTime),
    type: toStringOrNull(data.type),
    commitMode: toStringOrNull(data.commitMode),
    status: toStringOrNull(data.status),
    extendedStatus: toStringOrNull(data.extendedStatus),
    currentRefreshType: toStringOrNull(data.currentRefreshType),
    numberOfAttempts: toNumberOrNull(data.numberOfAttempts),
    initiatedBy: toStringOrNull(data.initiatedBy),
    serviceExceptionJson: toStringOrNull(data.serviceExceptionJson),
    objects: powerBIOptionalArray(data.objects, 'refresh object list').map((entry) => {
      const object = powerBIRecord(entry, 'refresh object')
      return {
        table: toStringOrNull(object.table),
        partition: toStringOrNull(object.partition),
        status: toStringOrNull(object.status),
      }
    }),
    messages: powerBIOptionalArray(data.messages, 'refresh message list').map((entry) => {
      const message = powerBIRecord(entry, 'refresh message')
      return {
        code: toStringOrNull(message.code),
        message: toStringOrNull(message.message),
        type: toStringOrNull(message.type),
      }
    }),
    refreshAttempts: projectRefreshAttempts(data.refreshAttempts),
  }
}

/** Power BI documents page order as an integer, but its own sample returns it as a string. */
function pageOrder(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value)
  return null
}

export function projectPowerBIReportPage(value: unknown): PowerBIReportPage {
  const data = powerBIRecord(value, 'report page')
  return {
    name: powerBIResourceString(data.name, 'report page', 'name'),
    displayName: toStringOrNull(data.displayName),
    order: pageOrder(data.order),
  }
}

function stringList(value: unknown, name: string): string[] {
  return powerBIOptionalArray(value, name).filter(
    (entry): entry is string => typeof entry === 'string'
  )
}

export function projectPowerBIRefreshSchedule(value: unknown): PowerBIRefreshSchedule {
  const data = powerBIRecord(value, 'refresh schedule')
  return {
    days: stringList(data.days, 'refresh schedule days'),
    times: stringList(data.times, 'refresh schedule times'),
    enabled: toBooleanOrNull(data.enabled),
    localTimeZoneId: toStringOrNull(data.localTimeZoneId),
    notifyOption: toStringOrNull(data.notifyOption),
  }
}

export function projectPowerBIParameter(value: unknown): PowerBIParameter {
  const data = powerBIRecord(value, 'semantic model parameter')
  return {
    name: powerBIResourceString(data.name, 'semantic model parameter', 'name'),
    type: toStringOrNull(data.type),
    isRequired: toBooleanOrNull(data.isRequired),
    currentValue: toStringOrNull(data.currentValue),
    suggestedValues: stringList(data.suggestedValues, 'parameter suggested values'),
  }
}

export function projectPowerBIDatasource(value: unknown): PowerBIDatasource {
  const data = powerBIRecord(value, 'data source')
  const details =
    data.connectionDetails == null
      ? null
      : powerBIRecord(data.connectionDetails, 'data source connection details')
  return {
    datasourceType: toStringOrNull(data.datasourceType),
    datasourceId: toStringOrNull(data.datasourceId),
    gatewayId: toStringOrNull(data.gatewayId),
    connectionDetails: details && {
      server: toStringOrNull(details.server),
      database: toStringOrNull(details.database),
      url: toStringOrNull(details.url),
      path: toStringOrNull(details.path),
      kind: toStringOrNull(details.kind),
      account: toStringOrNull(details.account),
      domain: toStringOrNull(details.domain),
      emailAddress: toStringOrNull(details.emailAddress),
      loginServer: toStringOrNull(details.loginServer),
      classInfo: toStringOrNull(details.classInfo),
    },
  }
}

export function projectPowerBIWorkspaceUser(value: unknown): PowerBIWorkspaceUser {
  const data = powerBIRecord(value, 'workspace user')
  return {
    identifier: toStringOrNull(data.identifier),
    displayName: toStringOrNull(data.displayName),
    emailAddress: toStringOrNull(data.emailAddress),
    groupUserAccessRight: toStringOrNull(data.groupUserAccessRight),
    principalType: toStringOrNull(data.principalType),
    userType: toStringOrNull(data.userType),
  }
}

export function appendPowerBIQueryError(
  errors: PowerBIQueryError[],
  value: unknown,
  scope: PowerBIQueryError['scope']
): void {
  if (value === undefined || value === null) return
  const error = powerBIRecord(value, 'query error')
  const diagnostic = isRecordLike(error['pbi.error']) ? error['pbi.error'] : null
  const details = error.details ?? diagnostic?.details ?? null
  let message = toStringOrNull(error.message) ?? toStringOrNull(diagnostic?.message)
  if (message === null && Array.isArray(details)) {
    for (const entry of details) {
      if (
        isRecordLike(entry) &&
        entry.code === 'DetailsMessage' &&
        isRecordLike(entry.detail) &&
        typeof entry.detail.value === 'string' &&
        entry.detail.value.trim()
      ) {
        message = entry.detail.value
        break
      }
    }
  }
  errors.push({
    scope,
    code: toStringOrNull(error.code) ?? toStringOrNull(diagnostic?.code),
    message,
    details,
  })
}
