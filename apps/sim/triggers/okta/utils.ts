import { OktaIcon } from '@/components/icons'
import type { SubBlockConfig } from '@/blocks/types'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig, TriggerOutput } from '@/triggers/types'

interface OktaTriggerDefinition {
  id: string
  /** Dropdown label, also named in the setup steps. */
  label: string
  description: string
  /** Defaults to the label prefixed with Okta. */
  name?: string
}

interface OktaEventTriggerDefinition extends OktaTriggerDefinition {
  /** System Log event type the trigger's event hook subscribes to. */
  eventType: string
}

/**
 * Okta single-event triggers and the System Log event type each subscribes its event hook to.
 * Every type here is tagged `event-hook-eligible` in Okta's event type catalog.
 */
const OKTA_EVENT_TRIGGERS: readonly OktaEventTriggerDefinition[] = [
  {
    id: 'okta_user_created',
    label: 'User Created',
    eventType: 'user.lifecycle.create',
    description: 'Trigger workflow when a user is created in Okta',
  },
  {
    id: 'okta_user_activated',
    label: 'User Activated',
    eventType: 'user.lifecycle.activate',
    description: 'Trigger workflow when a user is activated in Okta',
  },
  {
    id: 'okta_user_deactivated',
    label: 'User Deactivated',
    eventType: 'user.lifecycle.deactivate',
    description: 'Trigger workflow when a user is deactivated in Okta',
  },
  {
    id: 'okta_user_suspended',
    label: 'User Suspended',
    eventType: 'user.lifecycle.suspend',
    description: 'Trigger workflow when a user is suspended in Okta',
  },
  {
    id: 'okta_user_unsuspended',
    label: 'User Unsuspended',
    eventType: 'user.lifecycle.unsuspend',
    description: 'Trigger workflow when a suspended user is unsuspended in Okta',
  },
  {
    id: 'okta_user_reactivated',
    label: 'User Reactivated',
    eventType: 'user.lifecycle.reactivate',
    description: 'Trigger workflow when a deactivated user is reactivated in Okta',
  },
  {
    id: 'okta_user_deletion_initiated',
    label: 'User Deletion Initiated',
    eventType: 'user.lifecycle.delete.initiated',
    description: 'Trigger workflow when deletion of a user starts in Okta',
  },
  {
    id: 'okta_user_locked',
    label: 'User Account Locked',
    eventType: 'user.account.lock',
    description: 'Trigger workflow when Okta locks a user account',
  },
  {
    id: 'okta_user_unlocked',
    label: 'User Account Unlocked',
    eventType: 'user.account.unlock',
    description: 'Trigger workflow when a user account is unlocked automatically (not by an admin)',
  },
  {
    id: 'okta_user_unlocked_by_admin',
    label: 'User Account Unlocked by Admin',
    eventType: 'user.account.unlock_by_admin',
    description: 'Trigger workflow when an admin unlocks a user account in Okta',
  },
  {
    id: 'okta_user_password_reset',
    label: 'User Password Reset',
    eventType: 'user.account.reset_password',
    description: 'Trigger workflow when a user password is reset in Okta',
  },
  {
    id: 'okta_user_password_updated',
    label: 'User Password Updated',
    eventType: 'user.account.update_password',
    description: "Trigger workflow when an Okta user's password is updated",
  },
  {
    id: 'okta_user_profile_updated',
    label: 'User Profile Updated',
    eventType: 'user.account.update_profile',
    description: 'Trigger workflow when a user profile is updated in Okta',
  },
  {
    id: 'okta_user_added_to_group',
    label: 'User Added to Group',
    eventType: 'group.user_membership.add',
    description: 'Trigger workflow when a user is added to a group in Okta',
  },
  {
    id: 'okta_user_removed_from_group',
    label: 'User Removed from Group',
    eventType: 'group.user_membership.remove',
    description: 'Trigger workflow when a user is removed from a group in Okta',
  },
  {
    id: 'okta_user_assigned_to_app',
    label: 'User Assigned to App',
    eventType: 'application.user_membership.add',
    description: 'Trigger workflow when a user is assigned to an app in Okta',
  },
  {
    id: 'okta_user_unassigned_from_app',
    label: 'User Unassigned from App',
    eventType: 'application.user_membership.remove',
    description: 'Trigger workflow when a user is unassigned from an app in Okta',
  },
  {
    id: 'okta_user_app_assignment_updated',
    label: 'User App Assignment Updated',
    eventType: 'application.user_membership.update',
    description: 'Trigger workflow when a user app assignment is updated in Okta',
  },
]

/** The catch-all trigger: one event hook for every event type the single-event triggers cover. */
const OKTA_ALL_EVENTS_TRIGGER: OktaTriggerDefinition = {
  id: 'okta_webhook',
  label: 'All User, Group, and App Events',
  name: 'Okta User, Group, and App Events',
  description:
    'Trigger workflow on any Okta user lifecycle, account, group membership, or app assignment event Sim supports',
}

const OKTA_TRIGGERS_BY_ID: ReadonlyMap<string, OktaTriggerDefinition> = new Map(
  [...OKTA_EVENT_TRIGGERS, OKTA_ALL_EVENTS_TRIGGER].map((trigger) => [trigger.id, trigger])
)

const OKTA_TRIGGER_EVENT_TYPES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ...OKTA_EVENT_TRIGGERS.map((trigger): [string, ReadonlySet<string>] => [
    trigger.id,
    new Set([trigger.eventType]),
  ]),
  [OKTA_ALL_EVENTS_TRIGGER.id, new Set(OKTA_EVENT_TRIGGERS.map((trigger) => trigger.eventType))],
])

/** Options of the trigger type dropdown, shared by every Okta trigger. */
const oktaTriggerOptions = [...OKTA_TRIGGERS_BY_ID.values()].map(({ label, id }) => ({
  label,
  id,
}))

/**
 * The Okta event types a trigger subscribes to, or undefined for an unknown trigger.
 * `okta_webhook` covers every event type the single-event triggers do.
 */
export function getOktaTriggerEventTypes(triggerId: string): ReadonlySet<string> | undefined {
  return OKTA_TRIGGER_EVENT_TYPES.get(triggerId)
}

/** Credential field shown above the webhook URL. */
function buildOktaTriggerFields(triggerId: string): SubBlockConfig[] {
  return [
    {
      id: 'triggerCredentials',
      title: 'Okta Account',
      type: 'oauth-input',
      description:
        'Sim creates an Okta event hook with this API token and deletes it when the workflow is undeployed.',
      serviceId: 'okta',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      placeholder: 'Select Okta credential',
      required: true,
      mode: 'trigger',
      condition: { field: 'selectedTriggerId', value: triggerId },
    },
  ]
}

/** Setup steps shown in the trigger panel. Sim registers and verifies the hook itself. */
function oktaSetupInstructions(eventLabel: string): string {
  const instructions = [
    'Select a saved Okta API token above, or add one. The admin who created the token must be allowed to manage event hooks, such as a Super Administrator.',
    `Deploy the workflow. Sim creates an Okta event hook for <strong>${eventLabel}</strong>, answers Okta's verification request, checks the secret on every delivery, and deletes the hook when the workflow is undeployed.`,
    'Each deployed Okta trigger uses one event hook, and Okta allows at most 25 active hooks per org. Use <strong>All User, Group, and App Events</strong> to cover several events with one hook.',
    'Okta groups events that happen close together into one delivery of up to 100 events, and the workflow runs once per delivery. The earliest event fills the fields below, and <strong>events</strong> holds them all, so iterate over <strong>events</strong> to handle every user.',
  ]

  return instructions
    .map(
      (instruction, index) =>
        `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
    )
    .join('')
}

/**
 * Outputs of an Okta event hook delivery. Okta batches events, so the top-level fields describe
 * the earliest event that matches the trigger and `events` carries every matching event.
 */
function buildOktaOutputs(): Record<string, TriggerOutput> {
  return {
    eventId: {
      type: 'string',
      description: 'ID of the Okta delivery, the same when Okta retries it',
      nullable: true,
    },
    eventTime: {
      type: 'string',
      description: 'When Okta sent the delivery (ISO 8601)',
      nullable: true,
    },
    eventType: {
      type: 'string',
      description:
        'System Log event type of the earliest matching event, e.g. user.lifecycle.deactivate',
      nullable: true,
    },
    uuid: { type: 'string', description: 'System Log ID of the event', nullable: true },
    published: {
      type: 'string',
      description: 'When the event happened (ISO 8601)',
      nullable: true,
    },
    displayMessage: {
      type: 'string',
      description: 'Okta description of the event',
      nullable: true,
    },
    outcome: {
      type: 'string',
      description: 'Event outcome, e.g. SUCCESS or FAILURE',
      nullable: true,
    },
    actor: {
      id: { type: 'string', description: 'ID of who made the change', nullable: true },
      alternateId: {
        type: 'string',
        description: 'Actor login or email',
        nullable: true,
      },
      displayName: { type: 'string', description: 'Actor display name', nullable: true },
    },
    user: {
      id: {
        type: 'string',
        description:
          'ID of the affected user in the earliest matching event. A delivery can hold several users: iterate over events to handle each. On account-lock events this is the locked user, which Okta reports as the actor.',
        nullable: true,
      },
      alternateId: {
        type: 'string',
        description: 'Login of the affected user',
        nullable: true,
      },
      displayName: {
        type: 'string',
        description: 'Display name of the affected user',
        nullable: true,
      },
    },
    group: {
      id: {
        type: 'string',
        description: 'ID of the group, on group membership events',
        nullable: true,
      },
      displayName: {
        type: 'string',
        description: 'Name of the group, on group membership events',
        nullable: true,
      },
    },
    app: {
      id: {
        type: 'string',
        description: 'ID of the app, on app assignment events',
        nullable: true,
      },
      displayName: {
        type: 'string',
        description: 'Name of the app, on app assignment events',
        nullable: true,
      },
    },
    eventCount: {
      type: 'number',
      description:
        'Number of matching events in this delivery. More than 1 means several users or changes arrived together.',
    },
    events: {
      type: 'json',
      description:
        'Every matching System Log event in this delivery, earliest first (uuid, eventType, published, displayMessage, actor, target, outcome, client, and more). Iterate over it to handle every user in a batched delivery.',
    },
  }
}

/** Builds an Okta trigger from its definition. */
export function createOktaTrigger(
  triggerId: string,
  options: { includeDropdown?: boolean } = {}
): TriggerConfig {
  const trigger = OKTA_TRIGGERS_BY_ID.get(triggerId)
  if (!trigger) throw new Error(`Unknown Okta trigger: ${triggerId}`)
  return {
    id: trigger.id,
    name: trigger.name ?? `Okta ${trigger.label}`,
    provider: 'okta',
    description: trigger.description,
    version: '1.0.0',
    icon: OktaIcon,
    subBlocks: buildTriggerSubBlocks({
      triggerId: trigger.id,
      triggerOptions: oktaTriggerOptions,
      includeDropdown: options.includeDropdown,
      setupInstructions: oktaSetupInstructions(trigger.label),
      fieldsBeforeWebhookUrl: buildOktaTriggerFields(trigger.id),
    }),
    outputs: buildOktaOutputs(),
    webhook: { method: 'POST', headers: { 'Content-Type': 'application/json' } },
  }
}
