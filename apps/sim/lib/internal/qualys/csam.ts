import { toRecord } from '@sim/utils/object'
import {
  type QualysCredential,
  type QualysRequest,
  readQualysJson,
  sendQualysRequest,
} from '@/lib/internal/qualys/client'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { bool, num, records, text } from '@/lib/internal/qualys/values'

/** One CSAM filter criterion: a field token, an operator and a value, all as Qualys names them. */
export interface QualysAssetFilter {
  field: string
  operator: string
  value: string
}

function filterBody(input: { filters?: QualysAssetFilter[]; filterOperation?: 'AND' | 'OR' }) {
  if (!input.filters || input.filters.length === 0) return {}
  return {
    filters: input.filters,
    ...(input.filterOperation ? { operation: input.filterOperation } : {}),
  }
}

async function csamJson(
  credential: QualysCredential,
  request: Omit<QualysRequest, 'service' | 'accept'>,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const response = await sendQualysRequest(
    credential,
    { service: 'csam', accept: 'application/json', ...request },
    signal
  )
  const body = toRecord(await readQualysJson(response, signal))
  const code = text(body.responseCode)
  if (code && code !== 'SUCCESS') {
    throw new QualysOperationError(
      502,
      `Qualys asset inventory returned ${code}${text(body.responseMessage) ? `: ${text(body.responseMessage)}` : ''}`
    )
  }
  return body
}

/** Lifecycle dates come as ISO strings, null, or text such as "Not Announced"; all pass through. */
function lifecycleDate(value: unknown): string | null {
  const date = text(value)
  return date?.trim() ? date : null
}

function asset(value: Record<string, unknown>, includeSoftware: boolean) {
  const os = toRecord(value.operatingSystem)
  const osLifecycle = toRecord(os.lifecycle)
  const hardware = toRecord(value.hardware)
  const hardwareLifecycle = toRecord(hardware.lifecycle)
  const agent = toRecord(value.agent)
  return {
    assetId: num(value.assetId),
    assetUuid: text(value.assetUUID),
    hostId: text(value.hostId) ?? num(value.hostId)?.toString() ?? null,
    assetName: text(value.assetName),
    assetType: text(value.assetType),
    dnsName: text(value.dnsName),
    netbiosName: text(value.netbiosName),
    address: text(value.address),
    lastLoggedOnUser: text(value.lastLoggedOnUser),
    lastBoot: text(value.lastBoot),
    biosSerialNumber: text(value.biosSerialNumber),
    hardwareUuid: text(value.hwUUID),
    timeZone: text(value.timeZone),
    createdDate: text(value.createdDate),
    lastModifiedDate: text(value.lastModifiedDate),
    lastInventoryDate: text(value.sensorLastUpdatedDate),
    criticalityScore: num(toRecord(value.criticality).score),
    operatingSystem: {
      name: text(os.fullName) ?? text(os.osName),
      category: text(os.category),
      publisher: text(os.publisher),
      version: text(os.version),
      architecture: text(os.architecture),
      lifecycle: {
        gaDate: lifecycleDate(osLifecycle.gaDate),
        eolDate: lifecycleDate(osLifecycle.eolDate),
        eosDate: lifecycleDate(osLifecycle.eosDate),
        stage: text(osLifecycle.stage),
        eolSupportStage: text(osLifecycle.eolSupportStage)?.trim() || null,
        eosSupportStage: text(osLifecycle.eosSupportStage)?.trim() || null,
      },
    },
    hardware: {
      name: text(hardware.fullName),
      category: text(hardware.category),
      manufacturer: text(hardware.manufacturer),
      model: text(hardware.model),
      lifecycle: {
        introDate: lifecycleDate(hardwareLifecycle.introDate),
        gaDate: lifecycleDate(hardwareLifecycle.gaDate),
        eosDate: lifecycleDate(hardwareLifecycle.eosDate),
        obsoleteDate: lifecycleDate(hardwareLifecycle.obsoleteDate),
        stage: text(hardwareLifecycle.stage),
      },
    },
    agent: {
      version: text(agent.version) ?? num(agent.version)?.toString() ?? null,
      lastActivity: num(agent.lastActivity),
      lastCheckedIn: num(agent.lastCheckedIn),
      lastInventory: num(agent.lastInventory),
      errorStatus: bool(agent.errorStatus),
    },
    tags: records(toRecord(value.tagList).tag).map((tag) => ({
      id: num(tag.tagId),
      name: text(tag.tagName),
      criticalityScore: num(tag.criticalityScore),
    })),
    software: includeSoftware
      ? records(toRecord(value.softwareListData).software).map((software) => {
          const lifecycle = toRecord(software.lifecycle)
          return {
            name: text(software.fullName),
            productName: text(software.productName),
            publisher: text(software.publisher),
            version: text(software.version),
            category: text(software.category),
            installDate: text(software.installDate),
            lifecycle: {
              eolDate: lifecycleDate(lifecycle.eolDate),
              eosDate: lifecycleDate(lifecycle.eosDate),
              stage: text(lifecycle.stage),
            },
          }
        })
      : null,
  }
}

/** Fields left out of asset reads unless asked for: software lists are long, ports unused. */
function excludedFields(includeSoftware: boolean): string {
  return includeSoftware ? 'openPort' : 'software,openPort'
}

/** One page of devices matching CSAM filter criteria, with the cursor for the next page. */
export async function searchQualysAssets(
  credential: QualysCredential,
  input: {
    filters?: QualysAssetFilter[]
    filterOperation?: 'AND' | 'OR'
    pageSize?: number
    lastSeenAssetId?: string
    includeSoftware?: boolean
  },
  signal?: AbortSignal
) {
  const includeSoftware = input.includeSoftware ?? false
  const body = await csamJson(
    credential,
    {
      method: 'POST',
      path: '/rest/2.0/search/am/asset',
      query: {
        pageSize: input.pageSize ?? 100,
        lastSeenAssetId: input.lastSeenAssetId,
        excludeFields: excludedFields(includeSoftware),
      },
      json: filterBody(input),
    },
    signal
  )
  const assets = records(toRecord(body.assetListData).asset).map((item) =>
    asset(item, includeSoftware)
  )
  const lastSeenAssetId =
    text(body.lastSeenAssetId) ?? num(body.lastSeenAssetId)?.toString() ?? null
  return {
    assets,
    count: assets.length,
    hasMore: num(body.hasMore) === 1,
    lastSeenAssetId,
  }
}

/** How many devices match CSAM filter criteria. */
export async function countQualysAssets(
  credential: QualysCredential,
  input: { filters?: QualysAssetFilter[]; filterOperation?: 'AND' | 'OR' },
  signal?: AbortSignal
) {
  const body = await csamJson(
    credential,
    {
      method: 'POST',
      path: '/rest/2.0/count/am/asset',
      json: filterBody(input),
    },
    signal
  )
  return { count: num(body.count) }
}

/** One device by its CSAM asset id. */
export async function getQualysAsset(
  credential: QualysCredential,
  input: { assetId: string; includeSoftware?: boolean },
  signal?: AbortSignal
) {
  const includeSoftware = input.includeSoftware ?? false
  const body = await csamJson(
    credential,
    {
      method: 'GET',
      path: '/rest/2.0/get/am/asset',
      query: { assetId: input.assetId, excludeFields: excludedFields(includeSoftware) },
    },
    signal
  )
  const found = records(toRecord(body.assetListData).asset)[0]
  if (!found) throw new QualysOperationError(404, 'No Qualys asset has that ID')
  return { asset: asset(found, includeSoftware) }
}
