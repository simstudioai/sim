import { toRecord } from '@sim/utils/object'
import { normalizeStringArray } from '@/lib/core/utils/arrays'
import {
  MAX_ERROR_MESSAGE_LENGTH,
  type QualysCredential,
  readQualysJson,
  readQualysText,
  sendQualysRequest,
} from '@/lib/internal/qualys/client'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { idTexts, num, text } from '@/lib/internal/qualys/values'
import {
  parseQualysXml,
  type QualysXmlElement,
  xmlChild,
  xmlChildren,
  xmlNumber,
  xmlPath,
  xmlText,
} from '@/lib/internal/qualys/xml'

/** Detection result text can run to pages; this much of it is kept per detection. */
const MAX_RESULTS_CHARS = 4000
/** The KnowledgeBase threat intelligence id Qualys documents for the CISA KEV catalog. */
const CISA_KEV_THREAT_INTEL_ID = '18'
/** Qualys's warning code for a reply cut at the truncation limit. */
const TRUNCATION_WARNING_CODE = '1980'

type QueryValue = string | number | undefined

/**
 * Reads a VMDR reply and returns its root only when it is the list the endpoint documents.
 * Qualys can answer 200 with a `SIMPLE_RETURN` error and a proxy with an HTML page, and either
 * would otherwise read as an empty list.
 */
async function vmdrXml(
  credential: QualysCredential,
  path: string,
  query: Record<string, QueryValue>,
  expectedRoot: string,
  signal?: AbortSignal
): Promise<QualysXmlElement> {
  const response = await sendQualysRequest(
    credential,
    { service: 'vmdr', method: 'GET', path, query, accept: 'application/xml' },
    signal
  )
  const root = parseQualysXml(await readQualysText(response, signal))
  if (root.name === expectedRoot) return root
  if (root.name === 'SIMPLE_RETURN') {
    const reply = xmlChild(root, 'RESPONSE')
    const code = xmlText(reply, 'CODE')
    const detail = xmlText(reply, 'TEXT')?.slice(0, MAX_ERROR_MESSAGE_LENGTH)
    throw new QualysOperationError(
      502,
      [`Qualys returned an error instead of results${code ? ` (code ${code})` : ''}.`, detail]
        .filter(Boolean)
        .join(' ')
    )
  }
  throw new QualysOperationError(502, 'Qualys sent an unexpected reply instead of results.')
}

/** Tag filter parameters for host selection by tag name. */
function tagQuery(input: {
  tagNames?: string
  tagMatch?: 'any' | 'all'
}): Record<string, QueryValue> {
  if (!input.tagNames) return {}
  return {
    use_tags: 1,
    tag_set_by: 'name',
    tag_set_include: input.tagNames,
    tag_include_selector: input.tagMatch ?? 'any',
  }
}

/**
 * The paging state of a host list reply. A reply cut at the truncation limit carries a warning
 * whose URL holds the `id_min` for the next call.
 */
function truncation(response: QualysXmlElement | undefined): {
  truncated: boolean
  nextIdMin: string | null
} {
  const warning = xmlChild(response, 'WARNING')
  if (xmlText(warning, 'CODE') !== TRUNCATION_WARNING_CODE) {
    return { truncated: false, nextIdMin: null }
  }
  const nextIdMin = /[?&]id_min=(\d+)/.exec(xmlText(warning, 'URL') ?? '')?.[1] ?? null
  return { truncated: true, nextIdMin }
}

function hostTags(host: QualysXmlElement) {
  return xmlChildren(xmlChild(host, 'TAGS'), 'TAG').map((tag) => ({
    id: xmlText(tag, 'TAG_ID'),
    name: xmlText(tag, 'NAME'),
  }))
}

function hostIdentity(host: QualysXmlElement) {
  return {
    id: xmlText(host, 'ID'),
    assetId: xmlText(host, 'ASSET_ID'),
    ip: xmlText(host, 'IP'),
    dns: xmlText(host, 'DNS'),
    netbios: xmlText(host, 'NETBIOS'),
    os: xmlText(host, 'OS'),
    trackingMethod: xmlText(host, 'TRACKING_METHOD'),
    agentId: xmlText(host, 'QG_HOSTID'),
    tags: hostTags(host),
  }
}

function detection(element: QualysXmlElement, includeResults: boolean) {
  const qds = xmlChild(element, 'QDS')
  const factors = xmlChildren(xmlChild(element, 'QDS_FACTORS'), 'QDS_FACTOR').map((factor) => ({
    name: factor.attributes.name ?? '',
    value: factor.text,
  }))
  const factorValues = new Map(factors.map((item) => [item.name.toLowerCase(), item.value]))
  const results = includeResults ? xmlText(element, 'RESULTS') : null
  return {
    uniqueVulnId: xmlText(element, 'UNIQUE_VULN_ID'),
    qid: xmlNumber(element, 'QID'),
    type: xmlText(element, 'TYPE'),
    severity: xmlNumber(element, 'SEVERITY'),
    status: xmlText(element, 'STATUS'),
    port: xmlNumber(element, 'PORT'),
    protocol: xmlText(element, 'PROTOCOL'),
    firstFoundDateTime: xmlText(element, 'FIRST_FOUND_DATETIME'),
    lastFoundDateTime: xmlText(element, 'LAST_FOUND_DATETIME'),
    timesFound: xmlNumber(element, 'TIMES_FOUND'),
    lastTestDateTime: xmlText(element, 'LAST_TEST_DATETIME'),
    lastUpdateDateTime: xmlText(element, 'LAST_UPDATE_DATETIME'),
    lastFixedDateTime: xmlText(element, 'LAST_FIXED_DATETIME'),
    isIgnored: xmlText(element, 'IS_IGNORED') === '1',
    isDisabled: xmlText(element, 'IS_DISABLED') === '1',
    qds: num(qds?.text),
    qdsSeverity: qds?.attributes.severity ?? null,
    qdsFactors: factors,
    cisaVuln: factorValues.get('cisa_vuln')?.toUpperCase() === 'YES',
    cisaDueDate: num(factorValues.get('cisa_due_date')),
    cisaAddedDate: num(factorValues.get('cisa_added_date')),
    results: results ? results.slice(0, MAX_RESULTS_CHARS) : null,
    resultsTruncated: results !== null && results.length > MAX_RESULTS_CHARS,
  }
}

/** Open detections per host, with QDS factors (including the CISA KEV flag) and asset ids. */
export async function listQualysHostDetections(
  credential: QualysCredential,
  input: {
    qids?: string
    severities?: string
    status?: string
    detectionUpdatedSince?: string
    osPattern?: string
    hostIds?: string
    idMin?: string
    tagNames?: string
    tagMatch?: 'any' | 'all'
    includeResults?: boolean
    truncationLimit?: number
  },
  signal?: AbortSignal
) {
  const includeResults = input.includeResults ?? false
  const root = await vmdrXml(
    credential,
    '/api/6.0/fo/asset/host/vm/detection/',
    {
      action: 'list',
      show_qds: 1,
      show_qds_factors: 1,
      show_asset_id: 1,
      show_tags: 1,
      show_results: includeResults ? 1 : 0,
      truncation_limit: input.truncationLimit ?? 100,
      qids: input.qids,
      severities: input.severities,
      status: input.status,
      detection_updated_since: input.detectionUpdatedSince,
      os_pattern: input.osPattern,
      ids: input.hostIds,
      id_min: input.idMin,
      ...tagQuery(input),
    },
    'HOST_LIST_VM_DETECTION_OUTPUT',
    signal
  )
  const response = xmlChild(root, 'RESPONSE')
  const hosts = xmlChildren(xmlChild(response, 'HOST_LIST'), 'HOST').map((host) => {
    const detections = xmlChildren(xmlChild(host, 'DETECTION_LIST'), 'DETECTION').map((item) =>
      detection(item, includeResults)
    )
    return {
      ...hostIdentity(host),
      lastScanDateTime: xmlText(host, 'LAST_SCAN_DATETIME'),
      lastVmScannedDate: xmlText(host, 'LAST_VM_SCANNED_DATE'),
      lastVmAuthScannedDate: xmlText(host, 'LAST_VM_AUTH_SCANNED_DATE'),
      detections,
      detectionCount: detections.length,
    }
  })
  return { hosts, hostCount: hosts.length, ...truncation(response) }
}

/** Hosts with their TruRisk scores and agent activity, for subscriptions without CSAM. */
export async function listQualysHosts(
  credential: QualysCredential,
  input: {
    hostIds?: string
    idMin?: string
    osPattern?: string
    tagNames?: string
    tagMatch?: 'any' | 'all'
    truncationLimit?: number
  },
  signal?: AbortSignal
) {
  const root = await vmdrXml(
    credential,
    '/api/6.0/fo/asset/host/',
    {
      action: 'list',
      details: 'All',
      show_asset_id: 1,
      show_trurisk: 1,
      show_tags: 1,
      truncation_limit: input.truncationLimit ?? 100,
      ids: input.hostIds,
      id_min: input.idMin,
      os_pattern: input.osPattern,
      ...tagQuery(input),
    },
    'HOST_LIST_OUTPUT',
    signal
  )
  const response = xmlChild(root, 'RESPONSE')
  const hosts = xmlChildren(xmlChild(response, 'HOST_LIST'), 'HOST').map((host) => ({
    ...hostIdentity(host),
    truriskScore: xmlNumber(host, 'TRURISK_SCORE'),
    assetCriticalityScore: xmlNumber(host, 'ASSET_CRITICALITY_SCORE'),
    firstFoundDate: xmlText(host, 'FIRST_FOUND_DATE'),
    lastActivity: xmlText(host, 'LAST_ACTIVITY'),
    lastBoot: xmlText(host, 'LAST_BOOT'),
    agentStatus: xmlText(host, 'AGENT_STATUS'),
    lastVulnScanDateTime: xmlText(host, 'LAST_VULN_SCAN_DATETIME'),
    lastVmScannedDate: xmlText(host, 'LAST_VM_SCANNED_DATE'),
    lastVmAuthScannedDate: xmlText(host, 'LAST_VM_AUTH_SCANNED_DATE'),
    lastComplianceScanDateTime: xmlText(host, 'LAST_COMPLIANCE_SCAN_DATETIME'),
  }))
  return { hosts, hostCount: hosts.length, ...truncation(response) }
}

function links(parent: QualysXmlElement | undefined, name: string) {
  return xmlChildren(parent, name).map((item) => ({
    id: xmlText(item, 'ID'),
    url: xmlText(item, 'URL'),
  }))
}

function cvss(element: QualysXmlElement | undefined) {
  if (!element) return null
  return {
    base: xmlNumber(element, 'BASE'),
    temporal: xmlNumber(element, 'TEMPORAL'),
    vector: xmlText(element, 'VECTOR_STRING'),
  }
}

/** What QIDs are: title, severity, CVEs, CVSS and threat intelligence, including the CISA KEV flag. */
export async function getQualysKbVulnerabilities(
  credential: QualysCredential,
  input: { qids: string; details?: 'Basic' | 'All' },
  signal?: AbortSignal
) {
  const root = await vmdrXml(
    credential,
    '/api/4.0/fo/knowledge_base/vuln/',
    { action: 'list', ids: input.qids, details: input.details ?? 'Basic' },
    'KNOWLEDGE_BASE_VULN_LIST_OUTPUT',
    signal
  )
  const vulnerabilities = xmlChildren(xmlPath(root, 'RESPONSE', 'VULN_LIST'), 'VULN').map(
    (vuln) => {
      const threatIntel = xmlChildren(xmlChild(vuln, 'THREAT_INTELLIGENCE'), 'THREAT_INTEL').map(
        (intel) => ({ id: intel.attributes.id ?? null, label: intel.text || null })
      )
      return {
        qid: xmlNumber(vuln, 'QID'),
        type: xmlText(vuln, 'VULN_TYPE'),
        severity: xmlNumber(vuln, 'SEVERITY_LEVEL'),
        title: xmlText(vuln, 'TITLE'),
        category: xmlText(vuln, 'CATEGORY'),
        patchable: xmlText(vuln, 'PATCHABLE') === '1',
        patchPublishedDate: xmlText(vuln, 'PATCH_PUBLISHED_DATE'),
        publishedDateTime: xmlText(vuln, 'PUBLISHED_DATETIME'),
        lastServiceModificationDateTime: xmlText(vuln, 'LAST_SERVICE_MODIFICATION_DATETIME'),
        cves: links(xmlChild(vuln, 'CVE_LIST'), 'CVE'),
        vendorReferences: links(xmlChild(vuln, 'VENDOR_REFERENCE_LIST'), 'VENDOR_REFERENCE'),
        cvss: cvss(xmlChild(vuln, 'CVSS')),
        cvssV3: cvss(xmlChild(vuln, 'CVSS_V3')),
        cvssV4: cvss(xmlChild(vuln, 'CVSS_V4')),
        threatIntel,
        isCisaKev: threatIntel.some((intel) => intel.id === CISA_KEV_THREAT_INTEL_ID),
        diagnosis: xmlText(vuln, 'DIAGNOSIS'),
        consequence: xmlText(vuln, 'CONSEQUENCE'),
        solution: xmlText(vuln, 'SOLUTION'),
      }
    }
  )
  return { vulnerabilities, count: vulnerabilities.length }
}

/** A QVS factor list: Qualys sends one comma-joined string inside an array. */
function factorList(value: unknown): string[] {
  return idTexts(value)
    .flatMap((item) => item.split(','))
    .map((item) => item.trim())
    .filter(Boolean)
}

/** Qualys's risk score for CVEs, with CVSS, EPSS, exploit maturity and the CISA KEV flag. */
export async function getQualysCveScores(
  credential: QualysCredential,
  input: { cves: string; details?: 'Basic' | 'All' },
  signal?: AbortSignal
) {
  const response = await sendQualysRequest(
    credential,
    {
      service: 'vmdr',
      method: 'GET',
      path: '/api/3.0/fo/knowledge_base/qvs/',
      query: { action: 'list', cve: input.cves, details: input.details ?? 'All' },
      accept: 'application/json',
    },
    signal
  )
  const body = await readQualysJson(response, signal)
  if (body !== null && (typeof body !== 'object' || Array.isArray(body))) {
    throw new QualysOperationError(502, 'Qualys returned QVS data in an unexpected shape')
  }
  const scores = Object.entries(toRecord(body)).map(([cve, value]) => {
    const base = toRecord(toRecord(value).base)
    const factors = toRecord(toRecord(value).contributingFactors)
    return {
      cve: text(base.id) ?? cve,
      qvs: num(base.qvs),
      qvsLastChangedDate: num(base.qvsLastChangedDate),
      nvdPublishedDate: num(base.nvdPublishedDate),
      cvss: num(factors.cvss),
      cvssVersion: text(factors.cvssVersion),
      cvssVector: text(factors.cvssString),
      epss: num(idTexts(factors.epss)[0]),
      exploitMaturity: factorList(factors.exploitMaturity),
      threatActors: factorList(factors.threatActors),
      trending: factorList(factors.trending),
      malwareNames: factorList(factors.malwareName),
      rti: factorList(factors.rti),
      cisaVuln: normalizeStringArray(factors.cisaVuln).some((flag) => flag.toUpperCase() === 'YES'),
      cisaDueDate: num(factors.cisaDueDate),
      cisaAddedDate: num(factors.cisaAddedDate),
    }
  })
  return { scores, count: scores.length }
}
