import type { OutputProperty } from '@/tools/types'

const nullableString = (description: string): OutputProperty => ({
  type: 'string',
  nullable: true,
  description,
})
const nullableNumber = (description: string): OutputProperty => ({
  type: 'number',
  nullable: true,
  description,
})
const nullableBoolean = (description: string): OutputProperty => ({
  type: 'boolean',
  nullable: true,
  description,
})
const stringList = (description: string): OutputProperty => ({
  type: 'array',
  description,
  items: { type: 'string' },
})

export const QUALYS_PAGE_OUTPUTS: Record<string, OutputProperty> = {
  pageNumber: { type: 'number', description: 'Page returned, counting from 0' },
  pageSize: { type: 'number', description: 'Rows asked for per page' },
  count: {
    type: 'number',
    description: 'Rows in this page; fewer than pageSize means this is the last page',
  },
}

export const QUALYS_PM_JOB_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: nullableString('Job ID'),
  name: nullableString('Job name'),
  type: nullableString('Job type, such as Install'),
  status: nullableString('Job status, such as Disabled'),
  platform: nullableString('Windows or Linux'),
  scheduleType: nullableString('How the job is scheduled, such as On-demand'),
  isRecurring: nullableBoolean('Whether the job repeats'),
  startDateTime: nullableString('Scheduled start'),
  lastScheduleDateTime: {
    type: 'json',
    nullable: true,
    description: 'When the job last ran, as Qualys sends it',
  },
  nextScheduleDateTime: {
    type: 'json',
    nullable: true,
    description: 'When the job runs next, as Qualys sends it',
  },
  timezone: nullableString('Time zone of the schedule'),
  timezoneType: nullableString('Whether the schedule follows the device or a fixed time zone'),
  assetCount: nullableNumber('Devices the job targets'),
  applicableAssetCount: nullableNumber('Targeted devices the job applies to'),
  taggedAssetCount: nullableNumber('Devices targeted through tags'),
  patchCount: nullableNumber('Patches in the job'),
  createdBy: nullableString('User who created the job'),
  createdDate: nullableNumber('When the job was created, in epoch milliseconds'),
}

export const QUALYS_PM_JOB_DETAIL_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  ...QUALYS_PM_JOB_OUTPUT_PROPERTIES,
  description: nullableString('Job description'),
  recurring: nullableBoolean('Whether the job repeats'),
  timeout: nullableNumber('How long a run may take'),
  timeoutUnit: nullableString('Unit of timeout'),
  assetIds: stringList('Devices the job targets directly'),
  assetTagIds: stringList('Tags whose devices the job targets'),
  exclusionAssetIds: stringList('Devices the job leaves out'),
  exclusionTagIds: stringList('Tags whose devices the job leaves out'),
  approvedPatches: stringList('Patch IDs the job deploys; look them up with Get Patch Details'),
  dynamicPatchesQQL: nullableString('Query that selects patches at run time, when used'),
  continueOnPatchFailure: nullableBoolean('Whether the job goes on after a patch fails'),
  completionPercent: nullableNumber('Percent of the current run complete'),
}

export const QUALYS_PM_DEVICE_RESULT_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  asset: {
    type: 'object',
    description: 'The device',
    properties: {
      id: nullableString('Patch Management asset ID'),
      name: nullableString('Device name'),
      operatingSystem: nullableString('Operating system'),
      lastLoggedOnUser: nullableString('Last user to log on'),
      tagIds: stringList('Tag IDs on the device'),
      addresses: stringList('IP addresses of the device'),
      installedPatches: nullableNumber('Patches installed in this run'),
      failedPatches: nullableNumber('Patches that failed in this run'),
      supersededPatches: nullableNumber('Patches skipped as superseded'),
      notApplicablePatches: nullableNumber('Patches that do not apply to the device'),
      skippedPatches: nullableNumber('Patches skipped'),
      pendingReboot: nullableNumber('Patches waiting for a reboot'),
    },
  },
  status: nullableString('Result status as Qualys names it, such as Completed With Failure'),
  statusLabel: nullableString('What the status means, in plain words'),
  statusCode: nullableString('Qualys status code'),
  startDateTime: nullableNumber('Run start on the device, in epoch milliseconds'),
  endDateTime: nullableNumber('Run end on the device, in epoch milliseconds'),
  statusDateTime: nullableNumber('When the status last changed, in epoch milliseconds'),
  jobSentOn: nullableNumber('When the job reached the agent, in epoch milliseconds'),
  scanDateTime: nullableNumber('Last patch scan of the device, in epoch milliseconds'),
  installed: stringList('Patch IDs installed'),
  failed: stringList('Patch IDs that failed'),
  superseded: stringList('Patch IDs skipped as superseded'),
  notApplicable: stringList('Patch IDs that did not apply'),
  failedActionsCount: nullableNumber('Failed actions'),
  successfulActionsCount: nullableNumber('Successful actions'),
  skippedActionsCount: nullableNumber('Skipped actions'),
  jobInstanceId: nullableNumber('Run this result belongs to'),
  runId: nullableNumber('Run number'),
  osIdentifier: nullableString('Operating system identifier'),
  pendingForRebootInAnotherJob: nullableBoolean('Whether another job holds a pending reboot'),
  pendingForRebootInAnotherJobName: nullableString('Name of the job holding the reboot'),
}

export const QUALYS_PM_PATCH_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: nullableString('Qualys patch ID'),
  title: nullableString('Patch title'),
  vendor: nullableString('Vendor'),
  vendorSeverity: nullableString('Vendor severity, such as Critical'),
  category: nullableString('Patch category'),
  type: nullableString('Patch type, such as OS or Application'),
  platform: nullableString('Windows or Linux'),
  kb: nullableString('Microsoft KB number, when there is one'),
  bulletin: nullableString('Vendor bulletin'),
  isSecurity: nullableBoolean('Whether it is a security patch'),
  rebootRequired: nullableBoolean('Whether it needs a reboot'),
  isSuperseded: nullableBoolean('Whether a later patch replaces it'),
  isRollback: nullableBoolean('Whether it can be rolled back'),
  isFeatureUpdate: nullableBoolean('Whether it is a feature update'),
  enabled: nullableBoolean('Whether it can be deployed'),
  downloadMethod: nullableString('How the agent gets it, such as Automatic or AcquireFromVendor'),
  qid: stringList('QIDs the patch fixes'),
  cve: stringList('CVEs the patch fixes'),
  appFamily: stringList('Application families'),
  product: stringList('Products'),
  architecture: stringList('Architectures'),
  supersedes: stringList('Patch IDs this patch replaces'),
  supersededBy: stringList('Patch IDs that replace this patch'),
  vendorLink: nullableString('Vendor page for the patch'),
  publishedDate: nullableNumber('Vendor release date, in epoch milliseconds'),
  modifiedDate: nullableNumber('Last change, in epoch milliseconds'),
  qualysPublishedDate: nullableNumber('When Qualys added it, in epoch milliseconds'),
}

export const QUALYS_PM_ASSET_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  id: nullableString('Patch Management asset ID'),
  name: nullableString('Device name'),
  operatingSystem: nullableString('Operating system'),
  osIdentifier: nullableString('Operating system identifier'),
  platform: nullableString('Windows or Linux'),
  architecture: nullableString('Architecture'),
  lastLoggedOnUser: nullableString('Last user to log on'),
  assetStatus: nullableString('Asset status'),
  scanStatus: nullableString('Last patch scan status'),
  statusCode: nullableString('Qualys status code'),
  statusDateTime: nullableNumber('When the status last changed, in epoch milliseconds'),
  scanDateTime: nullableNumber('Last patch scan, in epoch milliseconds'),
  agentVersion: nullableString('Cloud Agent version'),
  hardwareManufacturer: nullableString('Hardware manufacturer'),
  hardwareModel: nullableString('Hardware model'),
  addresses: stringList('IP addresses'),
  tagIds: stringList('Tag IDs'),
  activatedModules: stringList('Qualys modules active on the agent'),
  missingCount: nullableNumber('Missing patches'),
  installedCount: nullableNumber('Installed patches'),
  missingPatches: stringList('Missing patch IDs'),
  installedPatches: stringList('Installed patch IDs'),
}

export const QUALYS_MITIGATION_DEVICE_RESULT_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  asset: {
    type: 'object',
    description: 'The device',
    properties: {
      id: nullableString('Asset ID'),
      name: nullableString('Device name'),
      operatingSystem: nullableString('Operating system'),
      lastLoggedOnUser: nullableString('Last user to log on'),
      tagIds: stringList('Tag IDs on the device'),
      addresses: stringList('IP addresses of the device'),
    },
  },
  status: nullableString('Result status as Qualys names it'),
  statusLabel: nullableString('What the status means, in plain words'),
  statusCode: nullableString('Qualys status code'),
  startDateTime: nullableNumber('Run start on the device, in epoch milliseconds'),
  endDateTime: nullableNumber('Run end on the device, in epoch milliseconds'),
  statusDateTime: nullableNumber('When the status last changed, in epoch milliseconds'),
  scanDateTime: nullableNumber('Last scan of the device, in epoch milliseconds'),
  failedActionsCount: nullableNumber('Failed mitigation actions'),
  successfulActionsCount: nullableNumber('Successful mitigation actions'),
  skippedActionsCount: nullableNumber('Skipped mitigation actions'),
  partialActionsCount: nullableNumber('Partly applied mitigation actions'),
  jobInstanceId: nullableNumber('Run this result belongs to'),
  osIdentifier: nullableString('Operating system identifier'),
}

/** The envelope of a job results page, around the per-device result shape. */
export function qualysJobResultsOutputs(
  deviceProperties: Record<string, OutputProperty>
): Record<string, OutputProperty> {
  return {
    jobId: nullableString('Job ID'),
    jobName: nullableString('Job name'),
    assetCount: nullableNumber('Devices in the job'),
    createdBy: nullableString('User who created the job'),
    createdOn: nullableNumber('When the job was created, in epoch milliseconds'),
    assets: {
      type: 'array',
      description: 'Per-device results in this page',
      items: { type: 'object', properties: deviceProperties },
    },
    ...QUALYS_PAGE_OUTPUTS,
  }
}

const VMDR_TAG_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Asset tags on the host',
  items: {
    type: 'object',
    properties: { id: nullableString('Tag ID'), name: nullableString('Tag name') },
  },
}

const VMDR_HOST_IDENTITY_PROPERTIES: Record<string, OutputProperty> = {
  id: nullableString('VMDR host ID'),
  assetId: nullableString('Asset ID shared with CSAM and Patch Management insights'),
  ip: nullableString('IP address'),
  dns: nullableString('DNS name'),
  netbios: nullableString('NetBIOS name'),
  os: nullableString('Operating system'),
  trackingMethod: nullableString('How the host is tracked, such as IP'),
  agentId: nullableString('Cloud Agent host ID'),
  tags: VMDR_TAG_OUTPUT,
}

const QUALYS_DETECTION_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  uniqueVulnId: nullableString('Detection ID'),
  qid: nullableNumber('QID; look it up with Get Vulnerability Details'),
  type: nullableString('Confirmed, Potential or Info'),
  severity: nullableNumber('Qualys severity, 1 to 5'),
  status: nullableString('New, Active, Fixed or Re-Opened'),
  port: nullableNumber('Port, for network detections'),
  protocol: nullableString('Protocol, for network detections'),
  firstFoundDateTime: nullableString('First detected'),
  lastFoundDateTime: nullableString('Last detected'),
  timesFound: nullableNumber('Times detected'),
  lastTestDateTime: nullableString('Last tested'),
  lastUpdateDateTime: nullableString('Last updated'),
  lastFixedDateTime: nullableString('Last fixed, for fixed detections'),
  isIgnored: { type: 'boolean', description: 'Whether the detection is ignored' },
  isDisabled: { type: 'boolean', description: 'Whether the QID is disabled' },
  qds: nullableNumber('Qualys Detection Score, 1 to 100'),
  qdsSeverity: nullableString('QDS band, such as CRITICAL or HIGH'),
  qdsFactors: {
    type: 'array',
    description: 'The factors behind the QDS',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Factor name' },
        value: { type: 'string', description: 'Factor value' },
      },
    },
  },
  cisaVuln: {
    type: 'boolean',
    description: 'Whether the vulnerability is in the CISA Known Exploited Vulnerabilities catalog',
  },
  cisaDueDate: nullableNumber('CISA remediation due date, in epoch milliseconds'),
  cisaAddedDate: nullableNumber('When CISA added it to the catalog, in epoch milliseconds'),
  results: nullableString('Scan evidence, when includeResults is on'),
  resultsTruncated: { type: 'boolean', description: 'Whether results was cut short' },
}

export const QUALYS_HOST_PAGE_OUTPUTS: Record<string, OutputProperty> = {
  hostCount: { type: 'number', description: 'Hosts in this page' },
  truncated: { type: 'boolean', description: 'Whether more hosts remain' },
  nextIdMin: nullableString('Pass as idMin to get the next page; null on the last page'),
}

export const QUALYS_DETECTION_HOST_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  ...VMDR_HOST_IDENTITY_PROPERTIES,
  lastScanDateTime: nullableString('Last scan'),
  lastVmScannedDate: nullableString('Last vulnerability scan'),
  lastVmAuthScannedDate: nullableString('Last authenticated vulnerability scan'),
  detections: {
    type: 'array',
    description: 'Detections on the host',
    items: { type: 'object', properties: QUALYS_DETECTION_OUTPUT_PROPERTIES },
  },
  detectionCount: { type: 'number', description: 'Detections on the host in this reply' },
}

export const QUALYS_HOST_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  ...VMDR_HOST_IDENTITY_PROPERTIES,
  truriskScore: nullableNumber('TruRisk score of the host'),
  assetCriticalityScore: nullableNumber('Asset criticality score, 1 to 5'),
  firstFoundDate: nullableString('First seen'),
  lastActivity: nullableString('Last agent activity'),
  lastBoot: nullableString('Last boot'),
  agentStatus: nullableString('Cloud Agent status'),
  lastVulnScanDateTime: nullableString('Last vulnerability scan'),
  lastVmScannedDate: nullableString('Last vulnerability scan end'),
  lastVmAuthScannedDate: nullableString('Last authenticated vulnerability scan'),
  lastComplianceScanDateTime: nullableString('Last compliance scan'),
}

const VMDR_LINK_LIST = (description: string): OutputProperty => ({
  type: 'array',
  description,
  items: {
    type: 'object',
    properties: { id: nullableString('ID'), url: nullableString('Link') },
  },
})

const CVSS_OUTPUT = (description: string): OutputProperty => ({
  type: 'object',
  nullable: true,
  description,
  properties: {
    base: nullableNumber('Base score'),
    temporal: nullableNumber('Temporal score'),
    vector: nullableString('Vector string'),
  },
})

export const QUALYS_KB_VULNERABILITY_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  qid: nullableNumber('QID'),
  type: nullableString('Vulnerability, Potential Vulnerability or Information Gathered'),
  severity: nullableNumber('Qualys severity, 1 to 5'),
  title: nullableString('Title'),
  category: nullableString('Category'),
  patchable: { type: 'boolean', description: 'Whether a patch exists' },
  patchPublishedDate: nullableString('When the patch was published'),
  publishedDateTime: nullableString('When Qualys published the QID'),
  lastServiceModificationDateTime: nullableString('When Qualys last changed the QID'),
  cves: VMDR_LINK_LIST('CVEs the QID covers'),
  vendorReferences: VMDR_LINK_LIST('Vendor advisories'),
  cvss: CVSS_OUTPUT('CVSS v2'),
  cvssV3: CVSS_OUTPUT('CVSS v3'),
  cvssV4: CVSS_OUTPUT('CVSS v4'),
  threatIntel: {
    type: 'array',
    description: 'Threat intelligence flags',
    items: {
      type: 'object',
      properties: { id: nullableString('Flag ID'), label: nullableString('Flag name') },
    },
  },
  isCisaKev: {
    type: 'boolean',
    description: 'Whether the QID is in the CISA Known Exploited Vulnerabilities catalog',
  },
  diagnosis: nullableString('What the vulnerability is, with details=All'),
  consequence: nullableString('What exploiting it does, with details=All'),
  solution: nullableString('How to fix it, with details=All'),
}

export const QUALYS_CVE_SCORE_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  cve: { type: 'string', description: 'CVE ID' },
  qvs: nullableNumber('Qualys Vulnerability Score, 1 to 100'),
  qvsLastChangedDate: nullableNumber('When the QVS last changed, in epoch seconds'),
  nvdPublishedDate: nullableNumber('When NVD published the CVE, in epoch seconds'),
  cvss: nullableNumber('CVSS score'),
  cvssVersion: nullableString('CVSS version'),
  cvssVector: nullableString('CVSS vector'),
  epss: nullableNumber('EPSS probability of exploitation, 0 to 1'),
  exploitMaturity: stringList('Exploit maturity, such as poc or weaponized'),
  threatActors: stringList('Threat actors known to use it'),
  trending: stringList('Where it is trending'),
  malwareNames: stringList('Malware that uses it'),
  rti: stringList('Real-time threat indicators'),
  cisaVuln: {
    type: 'boolean',
    description: 'Whether the CVE is in the CISA Known Exploited Vulnerabilities catalog',
  },
  cisaDueDate: nullableNumber('CISA remediation due date, in epoch milliseconds'),
  cisaAddedDate: nullableNumber('When CISA added it, in epoch milliseconds'),
}

const LIFECYCLE_STAGE = nullableString('Lifecycle stage, such as GA, EOL or EOL/EOS')

export const QUALYS_CSAM_ASSET_OUTPUT_PROPERTIES: Record<string, OutputProperty> = {
  assetId: nullableNumber('CSAM asset ID'),
  assetUuid: nullableString('Asset UUID'),
  hostId: nullableString('VMDR host ID'),
  assetName: nullableString('Asset name'),
  assetType: nullableString('Asset type, such as HOST'),
  dnsName: nullableString('DNS name'),
  netbiosName: nullableString('NetBIOS name'),
  address: nullableString('IP address'),
  lastLoggedOnUser: nullableString('Last user to log on'),
  lastBoot: nullableString('Last boot'),
  biosSerialNumber: nullableString('BIOS serial number'),
  hardwareUuid: nullableString('Hardware UUID'),
  timeZone: nullableString('Time zone'),
  createdDate: nullableString('When CSAM first recorded the asset'),
  lastModifiedDate: nullableString('When the asset record last changed'),
  lastInventoryDate: nullableString('Last inventory from a sensor'),
  criticalityScore: nullableNumber('Asset criticality, 1 to 5'),
  operatingSystem: {
    type: 'object',
    description: 'Operating system and its support lifecycle',
    properties: {
      name: nullableString('Operating system'),
      category: nullableString('Category'),
      publisher: nullableString('Publisher'),
      version: nullableString('Version'),
      architecture: nullableString('Architecture'),
      lifecycle: {
        type: 'object',
        description: 'Support lifecycle',
        properties: {
          gaDate: nullableString('General availability date'),
          eolDate: nullableString('End-of-life date'),
          eosDate: nullableString('End-of-support date'),
          stage: LIFECYCLE_STAGE,
          eolSupportStage: nullableString('Support level after end of life'),
          eosSupportStage: nullableString('Support level after end of support'),
        },
      },
    },
  },
  hardware: {
    type: 'object',
    description: 'Hardware and its lifecycle',
    properties: {
      name: nullableString('Hardware'),
      category: nullableString('Category'),
      manufacturer: nullableString('Manufacturer'),
      model: nullableString('Model'),
      lifecycle: {
        type: 'object',
        description: 'Hardware lifecycle',
        properties: {
          introDate: nullableString('Introduction date'),
          gaDate: nullableString('General availability date'),
          eosDate: nullableString('End-of-support date'),
          obsoleteDate: nullableString('Obsolete date'),
          stage: LIFECYCLE_STAGE,
        },
      },
    },
  },
  agent: {
    type: 'object',
    description: 'Cloud Agent state',
    properties: {
      version: nullableString('Agent version'),
      lastActivity: nullableNumber('Last activity, in epoch milliseconds'),
      lastCheckedIn: nullableNumber('Last check-in, in epoch milliseconds'),
      lastInventory: nullableNumber('Last inventory, in epoch milliseconds'),
      errorStatus: nullableBoolean('Whether the agent reports an error'),
    },
  },
  tags: {
    type: 'array',
    description: 'Asset tags',
    items: {
      type: 'object',
      properties: {
        id: nullableNumber('Tag ID'),
        name: nullableString('Tag name'),
        criticalityScore: nullableNumber('Criticality the tag sets'),
      },
    },
  },
  software: {
    type: 'array',
    nullable: true,
    description: 'Installed software, when includeSoftware is on',
    items: {
      type: 'object',
      properties: {
        name: nullableString('Software'),
        productName: nullableString('Product'),
        publisher: nullableString('Publisher'),
        version: nullableString('Version'),
        category: nullableString('Category'),
        installDate: nullableString('Install date'),
        lifecycle: {
          type: 'object',
          description: 'Support lifecycle',
          properties: {
            eolDate: nullableString('End-of-life date'),
            eosDate: nullableString('End-of-support date'),
            stage: LIFECYCLE_STAGE,
          },
        },
      },
    },
  },
}

export const QUALYS_REASON_CODE_OUTPUT: OutputProperty = {
  type: 'array',
  description:
    'Patch failure reason codes a job progress report can carry, with what each means (Windows 3-15, Mac 301-314)',
  items: {
    type: 'object',
    properties: {
      code: { type: 'number', description: 'Reason code' },
      platform: { type: 'string', description: 'Windows or Mac' },
      name: { type: 'string', description: 'Qualys name for the code' },
      meaning: { type: 'string', description: 'What the code means' },
    },
  },
}
