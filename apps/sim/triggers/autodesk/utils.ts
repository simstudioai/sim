import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { SubBlockConfig } from '@/blocks/types'
import { AUTODESK_REGION_DROPDOWN_OPTIONS, DEFAULT_AUTODESK_REGION } from '@/tools/autodesk/shared'
import type { TriggerOutput } from '@/triggers/types'

/** The APS Webhooks scope key a hook is created with: one per event system. */
type AutodeskHookScope = 'folder' | 'workflow' | 'project'

interface AutodeskTriggerEvent {
  /** APS Webhooks system, e.g. `data` (Data Management). */
  system: string
  /** APS event name, exactly as the create-hook path takes it. */
  event: string
  scope: AutodeskHookScope
}

/**
 * Each trigger's APS Webhooks system, event, and hook scope.
 *
 * @see https://aps.autodesk.com/en/docs/webhooks/v1/reference/events/
 */
const AUTODESK_TRIGGER_EVENTS = {
  autodesk_docs_version_added: { system: 'data', event: 'dm.version.added', scope: 'folder' },
  autodesk_docs_version_modified: {
    system: 'data',
    event: 'dm.version.modified',
    scope: 'folder',
  },
  autodesk_docs_version_deleted: { system: 'data', event: 'dm.version.deleted', scope: 'folder' },
  autodesk_docs_folder_added: { system: 'data', event: 'dm.folder.added', scope: 'folder' },
  autodesk_model_derivative_translation_finished: {
    system: 'derivative',
    event: 'extraction.finished',
    scope: 'workflow',
  },
  autodesk_forma_issue_created: {
    system: 'autodesk.construction.issues',
    event: 'issue.created-1.0',
    scope: 'project',
  },
  autodesk_forma_issue_updated: {
    system: 'autodesk.construction.issues',
    event: 'issue.updated-1.0',
    scope: 'project',
  },
} as const satisfies Record<string, AutodeskTriggerEvent>

type AutodeskTriggerId = keyof typeof AUTODESK_TRIGGER_EVENTS

/** The APS system, event, and scope a trigger subscribes to, or undefined for an unknown trigger. */
export function getAutodeskTriggerEvent(triggerId: string): AutodeskTriggerEvent | undefined {
  return Object.hasOwn(AUTODESK_TRIGGER_EVENTS, triggerId)
    ? AUTODESK_TRIGGER_EVENTS[triggerId as AutodeskTriggerId]
    : undefined
}

export const autodeskDocsTriggerOptions = [
  { label: 'File Version Added', id: 'autodesk_docs_version_added' },
  { label: 'File Version Modified', id: 'autodesk_docs_version_modified' },
  { label: 'File Version Deleted', id: 'autodesk_docs_version_deleted' },
  { label: 'Folder Added', id: 'autodesk_docs_folder_added' },
]

export const autodeskModelDerivativeTriggerOptions = [
  { label: 'Translation Finished', id: 'autodesk_model_derivative_translation_finished' },
]

export const autodeskFormaTriggerOptions = [
  { label: 'Issue Created', id: 'autodesk_forma_issue_created' },
  { label: 'Issue Updated', id: 'autodesk_forma_issue_updated' },
]

/** Model Derivative workflow IDs: at most 36 letters, digits, or hyphens. */
export const AUTODESK_DERIVATIVE_WORKFLOW_ID_PATTERN = /^[A-Za-z0-9-]{1,36}$/

/** A hook always lives in one named region, so the trigger has no connection-default option. */
const REGION_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.filter((option) => option.id !== '')

type TriggerFieldCondition = { field: string; value: string }

/** The hub picker that feeds the project picker (canonical `hubId`, the selector context key). */
function hubField(condition: TriggerFieldCondition): SubBlockConfig {
  return {
    id: 'triggerHub',
    title: 'Hub',
    canvasNoun: 'a hub',
    type: 'project-selector',
    canonicalParamId: 'hubId',
    serviceId: 'autodesk',
    selectorKey: 'autodesk.hubs',
    dependsOn: ['triggerCredentials'],
    placeholder: 'Select hub',
    mode: 'trigger',
    condition,
  }
}

/**
 * Hub and project pickers that feed the folder picker. The project picker's canonical
 * `projectId` is the selector context key `autodesk.folders` reads.
 */
function hubAndProjectFields(condition: TriggerFieldCondition): SubBlockConfig[] {
  return [
    hubField(condition),
    {
      id: 'triggerProject',
      title: 'Project',
      canvasNoun: 'a project',
      type: 'project-selector',
      canonicalParamId: 'projectId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.projects',
      dependsOn: ['triggerCredentials', 'triggerHub'],
      placeholder: 'Select project',
      mode: 'trigger',
      condition,
    },
  ]
}

/**
 * Credential, scope, and region fields shown above the webhook URL. A hook lives in one APS
 * region, which must be where the watched data is stored, so the region is asked for up front.
 */
export function buildAutodeskTriggerFields(triggerId: AutodeskTriggerId): SubBlockConfig[] {
  const condition = { field: 'selectedTriggerId', value: triggerId }
  const { scope } = AUTODESK_TRIGGER_EVENTS[triggerId]

  const fields: SubBlockConfig[] = [
    {
      id: 'triggerCredentials',
      title: 'Autodesk Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'autodesk',
      requiredScopes: getDefaultToolScopesForProvider('autodesk'),
      placeholder: 'Select Autodesk account',
      description:
        scope === 'project'
          ? 'Sim creates the Autodesk webhook as this user and deletes it on undeploy. The user must be a Project Admin of the project.'
          : 'Sim creates the Autodesk webhook as this user and deletes it on undeploy. The user needs access to what is watched.',
      required: true,
      mode: 'trigger',
      condition,
    },
  ]

  if (scope === 'folder') {
    fields.push(
      ...hubAndProjectFields(condition),
      {
        id: 'triggerFolderSelector',
        title: 'Folder',
        canvasNoun: 'a folder',
        type: 'folder-selector',
        canonicalParamId: 'triggerFolderUrn',
        serviceId: 'autodesk',
        selectorKey: 'autodesk.folders',
        dependsOn: ['triggerCredentials', 'triggerHub', 'triggerProject'],
        placeholder: 'Select folder to watch',
        description: 'Data Management folder to watch. Events in its subfolders fire too.',
        required: true,
        mode: 'trigger',
        condition,
      },
      {
        id: 'triggerFolderUrnInput',
        title: 'Folder URN',
        type: 'short-input',
        canonicalParamId: 'triggerFolderUrn',
        placeholder: 'urn:adsk.wipprod:fs.folder:co.abc123',
        description:
          'Data Management folder to watch. Events in its subfolders fire too. Use List Folder Contents or Get Top Folders to find the URN.',
        required: true,
        mode: 'trigger-advanced',
        condition,
      }
    )
  } else if (scope === 'workflow') {
    fields.push({
      id: 'triggerDerivativeWorkflowId',
      title: 'Model Derivative Workflow ID',
      type: 'short-input',
      placeholder: 'sim-translations',
      description:
        'Up to 36 letters, digits, or hyphens. Pass the same value as misc.workflow when you start a translation job; only those jobs fire this trigger.',
      required: true,
      mode: 'trigger',
      condition,
    })
  } else {
    fields.push(
      hubField(condition),
      {
        id: 'triggerProjectSelector',
        title: 'Project',
        canvasNoun: 'a project',
        type: 'project-selector',
        canonicalParamId: 'triggerProjectId',
        serviceId: 'autodesk',
        selectorKey: 'autodesk.projects',
        dependsOn: ['triggerCredentials', 'triggerHub'],
        placeholder: 'Select project to watch',
        description: 'ACC project to watch.',
        required: true,
        mode: 'trigger',
        condition,
      },
      {
        id: 'triggerProjectIdInput',
        title: 'Project ID',
        type: 'short-input',
        canonicalParamId: 'triggerProjectId',
        placeholder: 'e.g. b.1a2b3c4d-… or 1a2b3c4d-…',
        description: 'ACC project to watch. The "b." prefix is optional.',
        required: true,
        mode: 'trigger-advanced',
        condition,
      }
    )
  }

  fields.push({
    id: 'triggerRegion',
    title: 'Region',
    type: 'dropdown',
    options: REGION_OPTIONS,
    value: () => DEFAULT_AUTODESK_REGION,
    description: 'Data center where the watched data is stored. The webhook lives in this region.',
    mode: 'trigger',
    condition,
  })

  return fields
}

/** Setup steps shown in the trigger panel. Sim registers the hook, so there is nothing to paste. */
export function autodeskSetupInstructions(eventLabel: string): string {
  const instructions = [
    'Select the Autodesk account Sim should create the webhook with.',
    'Fill in what to watch and the region where that data is stored.',
    `Deploy the workflow. Sim creates an Autodesk webhook for <strong>${eventLabel}</strong> with its own signing secret, verifies every delivery, and deletes the webhook when the workflow is undeployed.`,
  ]

  return instructions
    .map(
      (instruction, index) =>
        `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
    )
    .join('')
}

/** Fields every Autodesk delivery carries in its envelope. */
function buildEnvelopeOutputs(): Record<string, TriggerOutput> {
  return {
    event: { type: 'string', description: 'APS event name, e.g. dm.version.added' },
    hookId: { type: 'string', description: 'ID of the Autodesk webhook that sent the event' },
    resourceUrn: {
      type: 'string',
      description: 'URN of the resource the event is about',
      nullable: true,
    },
  }
}

function buildPayloadOutput(description: string): Record<string, TriggerOutput> {
  return { payload: { type: 'json', description } }
}

const DM_FIELD_OUTPUTS = {
  name: { type: 'string', description: 'Item name', nullable: true },
  ext: { type: 'string', description: 'File extension', nullable: true },
  version: { type: 'string', description: 'Version number, e.g. 1', nullable: true },
  sizeInBytes: { type: 'number', description: 'File size in bytes', nullable: true },
  source: { type: 'string', description: 'URN of the version or folder', nullable: true },
  lineageUrn: {
    type: 'string',
    description: 'URN of the item (lineage) the version belongs to',
    nullable: true,
  },
  parentFolderUrn: { type: 'string', description: 'URN of the parent folder', nullable: true },
  project: { type: 'string', description: 'Project ID', nullable: true },
  tenant: { type: 'string', description: 'Tenant ID', nullable: true },
  state: { type: 'string', description: 'Content state, e.g. CONTENT_AVAILABLE', nullable: true },
  creator: { type: 'string', description: 'ID of the creator', nullable: true },
  createdTime: { type: 'string', description: 'When it was created', nullable: true },
  modifiedBy: { type: 'string', description: 'ID of the last modifier', nullable: true },
  modifiedTime: { type: 'string', description: 'When it was last modified', nullable: true },
  hidden: { type: 'boolean', description: 'Whether it is hidden', nullable: true },
  indexable: { type: 'boolean', description: 'Whether it is indexable', nullable: true },
  userId: { type: 'string', description: 'ID of the user who caused the event', nullable: true },
  ancestors: {
    type: 'array',
    description: 'Folders from the root to the parent, each with urn and name',
    nullable: true,
  },
  contentUrl: {
    type: 'string',
    description: 'OSS object URN of the file content',
    nullable: true,
  },
  modificationFlags: {
    type: 'json',
    description: 'What changed: newVersion, accessDefOrScopeChange, metadataOnly',
    nullable: true,
  },
  mimeType: { type: 'string', description: 'MIME type of the file', nullable: true },
  folderAggregatePath: {
    type: 'string',
    description: 'Path of the folder within the project',
    nullable: true,
  },
} as const satisfies Record<string, TriggerOutput>

type DataManagementField = keyof typeof DM_FIELD_OUTPUTS

/**
 * Data Management payload fields each event carries, exactly the keys of that event's official
 * example payload. `userId` is `user_info.id`, `contentUrl` is `contentURL`, and
 * `modificationFlags` is the parsed `modification_flags` JSON string.
 *
 * @see https://aps.autodesk.com/en/docs/webhooks/v1/reference/events/data_management_events/
 */
export const AUTODESK_DM_EVENT_FIELDS = {
  autodesk_docs_version_added: [
    'name',
    'ext',
    'version',
    'sizeInBytes',
    'source',
    'lineageUrn',
    'parentFolderUrn',
    'project',
    'tenant',
    'state',
    'creator',
    'createdTime',
    'modifiedBy',
    'modifiedTime',
    'hidden',
    'indexable',
    'userId',
    'ancestors',
  ],
  autodesk_docs_version_modified: [
    'name',
    'ext',
    'version',
    'sizeInBytes',
    'source',
    'lineageUrn',
    'parentFolderUrn',
    'project',
    'tenant',
    'state',
    'modifiedBy',
    'modifiedTime',
    'hidden',
    'indexable',
    'userId',
    'ancestors',
    'contentUrl',
    'modificationFlags',
  ],
  autodesk_docs_version_deleted: [
    'name',
    'ext',
    'sizeInBytes',
    'source',
    'lineageUrn',
    'parentFolderUrn',
    'project',
    'tenant',
    'state',
    'mimeType',
    'userId',
    'ancestors',
  ],
  autodesk_docs_folder_added: [
    'name',
    'source',
    'folderAggregatePath',
    'parentFolderUrn',
    'project',
    'tenant',
    'creator',
    'createdTime',
    'modifiedBy',
    'modifiedTime',
    'hidden',
    'indexable',
    'userId',
    'ancestors',
  ],
} as const satisfies Record<string, readonly DataManagementField[]>

type AutodeskDataManagementTriggerId = keyof typeof AUTODESK_DM_EVENT_FIELDS

/** Outputs of a Data Management (Autodesk Docs) trigger. */
export function buildAutodeskDataManagementOutputs(
  triggerId: AutodeskDataManagementTriggerId
): Record<string, TriggerOutput> {
  const fields: Record<string, TriggerOutput> = {}
  for (const field of AUTODESK_DM_EVENT_FIELDS[triggerId]) {
    fields[field] = DM_FIELD_OUTPUTS[field]
  }
  return {
    ...buildEnvelopeOutputs(),
    ...fields,
    ...buildPayloadOutput('Complete Data Management event payload'),
  }
}

/** Outputs of the Model Derivative `extraction.finished` trigger. */
export function buildAutodeskTranslationFinishedOutputs(): Record<string, TriggerOutput> {
  return {
    ...buildEnvelopeOutputs(),
    workflowId: {
      type: 'string',
      description: 'Model Derivative workflow ID the hook watches',
      nullable: true,
    },
    urn: {
      type: 'string',
      description: 'Base64-encoded URN of the source design',
      nullable: true,
    },
    status: {
      type: 'string',
      description: 'Outcome of the translation, e.g. success or failed',
      nullable: true,
    },
    eventType: {
      type: 'string',
      description: 'Model Derivative event type, e.g. EXTRACTION_FINISHED',
      nullable: true,
    },
    timestamp: {
      type: 'number',
      description: 'When the translation finished (epoch milliseconds)',
      nullable: true,
    },
    ...buildPayloadOutput('Complete Model Derivative event payload'),
  }
}

/** Outputs of an ACC Issues trigger; `issue.updated-1.0` also lists the changed attributes. */
export function buildAutodeskIssueOutputs(updated: boolean): Record<string, TriggerOutput> {
  return {
    ...buildEnvelopeOutputs(),
    issueId: { type: 'string', description: 'Issue ID', nullable: true },
    projectId: { type: 'string', description: 'ACC project ID', nullable: true },
    status: { type: 'string', description: 'Issue status, e.g. open', nullable: true },
    issueTypeId: { type: 'string', description: 'Issue type ID', nullable: true },
    issueSubtypeId: { type: 'string', description: 'Issue subtype ID', nullable: true },
    assignedTo: { type: 'string', description: 'ID of the assignee', nullable: true },
    assignedToType: {
      type: 'string',
      description: 'Kind of assignee',
      nullable: true,
    },
    dueDate: { type: 'string', description: 'Due date', nullable: true },
    updatedAt: { type: 'string', description: 'When the issue was last updated', nullable: true },
    watchers: { type: 'array', description: 'IDs of the issue watchers', nullable: true },
    ...(updated
      ? {
          changedAttributes: {
            type: 'array',
            description: 'Names of the attributes that changed',
            nullable: true,
          },
        }
      : {}),
    ...buildPayloadOutput('Complete issue event payload'),
  }
}
