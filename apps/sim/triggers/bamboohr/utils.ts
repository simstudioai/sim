import { getScopesForService } from '@/lib/oauth/utils'
import type { SubBlockConfig } from '@/blocks/types'
import type { TriggerOutput } from '@/triggers/types'

/** Trigger IDs mapped to the BambooHR event each one subscribes to. */
const BAMBOOHR_TRIGGER_EVENTS: Readonly<Record<string, string>> = {
  bamboohr_employee_created: 'employee.created',
  bamboohr_employee_updated: 'employee.updated',
  bamboohr_employee_deleted: 'employee.deleted',
}

export const bamboohrTriggerOptions = [
  { label: 'Employee Created', id: 'bamboohr_employee_created' },
  { label: 'Employee Updated', id: 'bamboohr_employee_updated' },
  { label: 'Employee Deleted', id: 'bamboohr_employee_deleted' },
]

/** The BambooHR event a trigger listens for, or undefined for an unknown trigger. */
export function getBambooHRTriggerEvent(triggerId: string): string | undefined {
  return Object.hasOwn(BAMBOOHR_TRIGGER_EVENTS, triggerId)
    ? BAMBOOHR_TRIGGER_EVENTS[triggerId]
    : undefined
}

/** Credential field, plus the watched fields that only update events take. */
export function buildBambooHRTriggerFields(triggerId: string): SubBlockConfig[] {
  const condition = { field: 'selectedTriggerId', value: triggerId }
  const fields: SubBlockConfig[] = [
    {
      id: 'triggerCredentials',
      title: 'BambooHR Account',
      type: 'oauth-input',
      description:
        'Sim creates the BambooHR webhook with this account and deletes it when the workflow is undeployed.',
      serviceId: 'bamboohr',
      credentialKind: 'any',
      requiredScopes: getScopesForService('bamboohr'),
      canonicalParamId: 'oauthCredential',
      placeholder: 'Select BambooHR account',
      required: true,
      mode: 'trigger',
      condition,
    },
  ]
  if (getBambooHRTriggerEvent(triggerId) === 'employee.updated') {
    fields.push({
      id: 'triggerMonitorFields',
      title: 'Fields to Watch',
      type: 'short-input',
      placeholder: 'Job Title, Department, Status',
      description: 'Comma-separated field names, aliases, or IDs. Runs when any of them changes.',
      required: true,
      mode: 'trigger',
      condition,
    })
  }
  return fields
}

/** Setup steps shown in the trigger panel. Sim registers the webhook, so the user only connects. */
export function bamboohrSetupInstructions(eventLabel: string, note: string): string {
  return [
    'Select a BambooHR account above, or connect one.',
    `Deploy the workflow. Sim creates a BambooHR webhook for <strong>${eventLabel}</strong>, verifies the signature of every delivery, and deletes the webhook when the workflow is undeployed.`,
    note,
    'The webhook belongs to the connected BambooHR user, and stops if that user is deactivated. Before you reconnect as a different user or company, undeploy the workflow, so Sim can delete the old webhook.',
  ]
    .map(
      (instruction, index) =>
        `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
    )
    .join('')
}

export function buildBambooHROutputs(): Record<string, TriggerOutput> {
  return {
    eventType: {
      type: 'string',
      description: 'BambooHR event, such as employee.updated',
      nullable: true,
    },
    timestamp: {
      type: 'string',
      description: 'When the event happened (ISO 8601)',
      nullable: true,
    },
    companyId: { type: 'string', description: 'BambooHR company ID', nullable: true },
    employeeId: {
      type: 'string',
      description: 'Internal employee ID; pass it to Get Employee for their details',
      nullable: true,
    },
    changedFields: {
      type: 'json',
      description:
        'Aliases of the watched fields that changed; empty unless an employee was updated',
    },
    payload: { type: 'json', description: 'Complete BambooHR webhook payload' },
  }
}
