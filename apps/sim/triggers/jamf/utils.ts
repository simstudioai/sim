import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { JamfIcon } from '@/components/icons'
import type { SubBlockConfig } from '@/blocks/types'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig, TriggerOutput } from '@/triggers/types'

type JamfEventKind =
  | 'device'
  | 'policy'
  | 'patchPolicy'
  | 'command'
  | 'group'
  | 'patch'
  | 'enrollment'
  | 'any'

interface JamfTriggerDefinition {
  id: string
  label: string
  description: string
  kind: JamfEventKind
  /** Jamf Pro webhook events that start the trigger, as Jamf Pro names them. */
  events: readonly string[]
}

const JAMF_ALL_EVENTS_TRIGGER_ID = 'jamf_webhook'

/** Each trigger's output kind, and the Jamf Pro events that start it. */
const JAMF_TRIGGERS: readonly JamfTriggerDefinition[] = [
  {
    id: 'jamf_computer_added',
    label: 'Computer Added',
    description: 'Trigger workflow when a computer enrolls for the first time',
    kind: 'device',
    events: ['ComputerAdded'],
  },
  {
    id: 'jamf_computer_inventory_completed',
    label: 'Computer Inventory Completed',
    description: 'Trigger workflow when a computer submits inventory',
    kind: 'device',
    events: ['ComputerInventoryCompleted'],
  },
  {
    id: 'jamf_computer_policy_finished',
    label: 'Computer Policy Finished',
    description: 'Trigger workflow when a policy runs on a computer, whether it succeeds or fails',
    kind: 'policy',
    events: ['ComputerPolicyFinished'],
  },
  {
    id: 'jamf_computer_patch_policy_completed',
    label: 'Computer Patch Policy Completed',
    description:
      'Trigger workflow when a patch policy finishes on a computer, whether the patch installed or not',
    kind: 'patchPolicy',
    events: ['ComputerPatchPolicyCompleted'],
  },
  {
    id: 'jamf_mobile_device_enrolled',
    label: 'Mobile Device Enrolled',
    description: 'Trigger workflow when a mobile device enrolls or re-enrolls',
    kind: 'device',
    events: ['MobileDeviceEnrolled'],
  },
  {
    id: 'jamf_mobile_device_unenrolled',
    label: 'Mobile Device Unenrolled',
    description: 'Trigger workflow when a mobile device stops being managed',
    kind: 'device',
    events: ['MobileDeviceUnEnrolled'],
  },
  {
    id: 'jamf_mobile_device_command_completed',
    label: 'Mobile Device Command Completed',
    description:
      'Trigger workflow when a command finishes on a mobile device, whether it succeeds or fails',
    kind: 'command',
    events: ['MobileDeviceCommandCompleted'],
  },
  {
    id: 'jamf_smart_group_membership_changed',
    label: 'Smart Group Membership Changed',
    description: 'Trigger workflow when devices join or leave a smart group',
    kind: 'group',
    events: ['SmartGroupComputerMembershipChange', 'SmartGroupMobileDeviceMembershipChange'],
  },
  {
    id: 'jamf_patch_software_title_updated',
    label: 'Patch Software Title Updated',
    description: 'Trigger workflow when a new version of a patch software title is available',
    kind: 'patch',
    events: ['PatchSoftwareTitleUpdated'],
  },
  {
    id: 'jamf_device_added_to_dep',
    label: 'Device Added to Automated Device Enrollment',
    description:
      'Trigger workflow when a device is assigned to your Automated Device Enrollment instance',
    kind: 'enrollment',
    events: ['DeviceAddedToDEP'],
  },
]

const JAMF_TRIGGERS_BY_ID: ReadonlyMap<string, JamfTriggerDefinition> = new Map(
  JAMF_TRIGGERS.map((trigger) => [trigger.id, trigger])
)

/** The lower-cased Jamf Pro events each single-event trigger matches. */
const JAMF_TRIGGER_EVENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  JAMF_TRIGGERS.map((trigger) => [
    trigger.id,
    new Set(trigger.events.map((event) => event.toLowerCase())),
  ])
)

const jamfTriggerOptions = [
  ...JAMF_TRIGGERS.map(({ label, id }) => ({ label, id })),
  { label: 'All Events', id: JAMF_ALL_EVENTS_TRIGGER_ID },
]

/** Carries the password for a certificate enrollment, so no trigger runs on it. */
const SECRET_EVENT = 'scepchallenge'

function webhookEvent(body: unknown): string {
  return (toStringOrNull(toRecord(toRecord(body).webhook).webhookEvent) ?? '').toLowerCase()
}

export function isJamfEventMatch(triggerId: string, body: unknown): boolean {
  const event = webhookEvent(body)
  if (!event || event === SECRET_EVENT) return false
  return (
    triggerId === JAMF_ALL_EVENTS_TRIGGER_ID ||
    (JAMF_TRIGGER_EVENTS.get(triggerId)?.has(event) ?? false)
  )
}

function jamfSetupInstructions(event: string): string {
  const instructions = [
    'Copy the <strong>Webhook URL</strong> above, and enter a long random <strong>Webhook Secret</strong>.',
    'In Jamf Pro, go to <strong>Settings &gt; Global &gt; Webhooks</strong> and click <strong>New</strong>.',
    'Paste the webhook URL, and choose the <strong>JSON</strong> format.',
    'Set the authentication type to <strong>Header Authentication</strong> and enter <code>{"X-Sim-Webhook-Secret":"your secret"}</code>.',
    `Set the webhook event to <strong>${event}</strong>. Each Jamf Pro webhook sends one event, so to receive several, add a webhook for each with the same URL and header.`,
    'Save the webhook, then deploy this workflow.',
  ]
  return instructions
    .map(
      (instruction, index) =>
        `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
    )
    .join('')
}

function buildJamfExtraFields(triggerId: string): SubBlockConfig[] {
  return [
    {
      id: 'webhookSecret',
      title: 'Webhook Secret',
      type: 'short-input',
      placeholder: 'Enter your webhook secret',
      description:
        'Required. Send the same value from Jamf Pro in the X-Sim-Webhook-Secret header.',
      password: true,
      required: true,
      mode: 'trigger',
      condition: { field: 'selectedTriggerId', value: triggerId },
    },
  ]
}

const DEVICE_OUTPUTS: Record<string, TriggerOutput> = {
  deviceId: { type: 'number', description: 'Jamf Pro device ID' },
  deviceName: { type: 'string', description: 'Device name' },
  serialNumber: { type: 'string', description: 'Serial number' },
  udid: { type: 'string', description: 'UDID' },
  managementId: { type: 'string', description: 'Management ID used for MDM commands' },
  model: { type: 'string', description: 'Model' },
  osVersion: { type: 'string', description: 'OS version' },
  username: { type: 'string', description: 'Assigned username' },
}

const KIND_OUTPUTS: Record<JamfEventKind, Record<string, TriggerOutput>> = {
  device: DEVICE_OUTPUTS,
  policy: {
    ...DEVICE_OUTPUTS,
    policyId: { type: 'number', description: 'Policy ID' },
    successful: { type: 'boolean', description: 'Whether the policy succeeded' },
  },
  patchPolicy: {
    ...DEVICE_OUTPUTS,
    patchPolicyId: { type: 'number', description: 'Patch policy ID' },
    patchPolicyName: { type: 'string', description: 'Patch policy name' },
    softwareTitleId: { type: 'number', description: 'Patch software title ID' },
    deployedVersion: { type: 'string', description: 'Version the policy installed' },
    successful: { type: 'boolean', description: 'Whether the patch installed' },
    actions: { type: 'array', description: 'Steps Jamf Pro recorded for the attempt' },
  },
  command: {
    ...DEVICE_OUTPUTS,
    mdmCommand: { type: 'string', description: 'MDM command that finished' },
    mdmCommandUuid: { type: 'string', description: 'MDM command UUID' },
  },
  group: {
    groupId: { type: 'number', description: 'Smart group ID' },
    groupName: { type: 'string', description: 'Smart group name' },
    isComputerGroup: { type: 'boolean', description: 'Whether it is a computer group' },
    addedDeviceIds: { type: 'array', description: 'IDs of the devices that joined' },
    removedDeviceIds: { type: 'array', description: 'IDs of the devices that left' },
  },
  patch: {
    titleId: { type: 'number', description: 'Patch software title ID' },
    titleName: { type: 'string', description: 'Patch software title' },
    latestVersion: { type: 'string', description: 'Latest version' },
    lastUpdate: { type: 'number', description: 'When the title changed (epoch milliseconds)' },
    reportUrls: { type: 'array', description: 'Patch report URLs' },
  },
  enrollment: {
    serialNumber: { type: 'string', description: 'Serial number' },
    model: { type: 'string', description: 'Model' },
    assetTag: { type: 'string', description: 'Asset tag from Apple' },
    description: { type: 'string', description: 'Device description' },
    deviceAssignedDate: { type: 'number', description: 'When the device was assigned' },
    enrollmentInstanceId: { type: 'number', description: 'Device enrollment instance ID' },
  },
  any: {},
}

function buildJamfOutputs(kind: JamfEventKind): Record<string, TriggerOutput> {
  return {
    eventType: { type: 'string', description: 'Jamf Pro event, such as ComputerAdded' },
    eventTimestamp: { type: 'number', description: 'When it happened (epoch milliseconds)' },
    webhookId: { type: 'number', description: 'Jamf Pro webhook ID' },
    webhookName: { type: 'string', description: 'Jamf Pro webhook name' },
    ...KIND_OUTPUTS[kind],
    event: { type: 'json', description: 'Full event payload' },
  }
}

function deviceInput(device: Record<string, unknown>): Record<string, unknown> {
  return {
    deviceId: toNumberOrNull(device.jssID),
    deviceName: toStringOrNull(device.deviceName),
    serialNumber: toStringOrNull(device.serialNumber),
    udid: toStringOrNull(device.udid),
    managementId: toStringOrNull(device.managementId),
    model: toStringOrNull(device.model),
    osVersion: toStringOrNull(device.osVersion),
    username: toStringOrNull(device.username),
  }
}

function kindInput(kind: JamfEventKind, event: Record<string, unknown>): Record<string, unknown> {
  switch (kind) {
    case 'group':
      return {
        groupId: toNumberOrNull(event.jssid),
        groupName: toStringOrNull(event.name),
        isComputerGroup: toBooleanOrNull(event.computer),
        addedDeviceIds: toArray(event.groupAddedDevicesIds),
        removedDeviceIds: toArray(event.groupRemovedDevicesIds),
      }
    case 'patch':
      return {
        titleId: toNumberOrNull(event.jssID),
        titleName: toStringOrNull(event.name),
        latestVersion: toStringOrNull(event.latestVersion),
        lastUpdate: toNumberOrNull(event.lastUpdate),
        reportUrls: toArray(event.reportUrls),
      }
    case 'enrollment':
      return {
        serialNumber: toStringOrNull(event.serialNumber),
        model: toStringOrNull(event.model),
        assetTag: toStringOrNull(event.assetTag),
        description: toStringOrNull(event.description),
        deviceAssignedDate: toNumberOrNull(event.deviceAssignedDate),
        enrollmentInstanceId: toNumberOrNull(event.deviceEnrollmentProgramInstanceId),
      }
    case 'any':
      return {}
    case 'device':
      return deviceInput(event)
    case 'policy':
      return {
        ...deviceInput(toRecord(event.computer)),
        policyId: toNumberOrNull(event.policyId),
        successful: toBooleanOrNull(event.successful),
      }
    case 'patchPolicy': {
      const { action } = toRecord(event.eventActions)
      return {
        ...deviceInput(toRecord(event.computer)),
        patchPolicyId: toNumberOrNull(event.patchPolicyId),
        patchPolicyName: toStringOrNull(event.patchPolicyName),
        softwareTitleId: toNumberOrNull(event.softwareTitleId),
        deployedVersion: toStringOrNull(event.deployedVersion),
        successful: toBooleanOrNull(event.successful),
        actions:
          action === undefined || action === null ? [] : Array.isArray(action) ? action : [action],
      }
    }
    case 'command':
      return {
        ...deviceInput(event),
        mdmCommand: toStringOrNull(event.mdmCommand),
        mdmCommandUuid: toStringOrNull(event.mdmCommandUUID),
      }
  }
}

/** The workflow input for a delivery, with the keys {@link buildJamfOutputs} declares. */
export function buildJamfInput(triggerId: string, body: unknown): Record<string, unknown> {
  const { webhook, event } = toRecord(body)
  const source = toRecord(webhook)
  const details = toRecord(event)
  return {
    eventType: toStringOrNull(source.webhookEvent),
    eventTimestamp: toNumberOrNull(source.eventTimestamp),
    webhookId: toNumberOrNull(source.id),
    webhookName: toStringOrNull(source.name),
    ...kindInput(JAMF_TRIGGERS_BY_ID.get(triggerId)?.kind ?? 'any', details),
    event: details,
  }
}

/** Builds a Jamf Pro trigger from its definition, or the all-events trigger for `jamf_webhook`. */
export function createJamfTrigger(
  triggerId: string,
  options: { includeDropdown?: boolean } = {}
): TriggerConfig {
  const trigger = JAMF_TRIGGERS_BY_ID.get(triggerId)
  if (!trigger && triggerId !== JAMF_ALL_EVENTS_TRIGGER_ID) {
    throw new Error(`Unknown Jamf trigger: ${triggerId}`)
  }
  return {
    id: triggerId,
    name: trigger ? `Jamf Pro ${trigger.label}` : 'Jamf Pro Webhook (All Events)',
    provider: 'jamf',
    description: trigger?.description ?? 'Trigger workflow when any Jamf Pro webhook arrives',
    version: '1.0.0',
    icon: JamfIcon,
    subBlocks: buildTriggerSubBlocks({
      triggerId,
      triggerOptions: jamfTriggerOptions,
      includeDropdown: options.includeDropdown,
      setupInstructions: jamfSetupInstructions(
        trigger ? trigger.events.join(' or ') : 'the events you want'
      ),
      extraFields: buildJamfExtraFields(triggerId),
    }),
    outputs: buildJamfOutputs(trigger?.kind ?? 'any'),
    webhook: { method: 'POST', headers: { 'Content-Type': 'application/json' } },
  }
}
