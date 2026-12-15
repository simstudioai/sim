import type { SubBlockConfig } from '@/blocks/types'
import type { TriggerOutput } from '@/triggers/types'

/**
 * Okta System Log event types each single-event trigger subscribes its event hook to. Every type
 * here is tagged `event-hook-eligible` in Okta's event type catalog.
 */
const OKTA_SINGLE_EVENT_TYPES: Readonly<Record<string, string>> = {
  okta_user_created: 'user.lifecycle.create',
  okta_user_activated: 'user.lifecycle.activate',
  okta_user_deactivated: 'user.lifecycle.deactivate',
  okta_user_suspended: 'user.lifecycle.suspend',
  okta_user_unsuspended: 'user.lifecycle.unsuspend',
  okta_user_reactivated: 'user.lifecycle.reactivate',
  okta_user_deletion_initiated: 'user.lifecycle.delete.initiated',
  okta_user_locked: 'user.account.lock',
  okta_user_unlocked: 'user.account.unlock',
  okta_user_unlocked_by_admin: 'user.account.unlock_by_admin',
  okta_user_password_reset: 'user.account.reset_password',
  okta_user_password_updated: 'user.account.update_password',
  okta_user_profile_updated: 'user.account.update_profile',
  okta_user_added_to_group: 'group.user_membership.add',
  okta_user_removed_from_group: 'group.user_membership.remove',
  okta_user_assigned_to_app: 'application.user_membership.add',
  okta_user_unassigned_from_app: 'application.user_membership.remove',
  okta_user_app_assignment_updated: 'application.user_membership.update',
}

/** Options of the trigger type dropdown, shared by every Okta trigger. */
export const oktaTriggerOptions = [
  { label: 'User Created', id: 'okta_user_created' },
  { label: 'User Activated', id: 'okta_user_activated' },
  { label: 'User Deactivated', id: 'okta_user_deactivated' },
  { label: 'User Suspended', id: 'okta_user_suspended' },
  { label: 'User Unsuspended', id: 'okta_user_unsuspended' },
  { label: 'User Reactivated', id: 'okta_user_reactivated' },
  { label: 'User Deletion Initiated', id: 'okta_user_deletion_initiated' },
  { label: 'User Account Locked', id: 'okta_user_locked' },
  { label: 'User Account Unlocked', id: 'okta_user_unlocked' },
  { label: 'User Account Unlocked by Admin', id: 'okta_user_unlocked_by_admin' },
  { label: 'User Password Reset', id: 'okta_user_password_reset' },
  { label: 'User Password Updated', id: 'okta_user_password_updated' },
  { label: 'User Profile Updated', id: 'okta_user_profile_updated' },
  { label: 'User Added to Group', id: 'okta_user_added_to_group' },
  { label: 'User Removed from Group', id: 'okta_user_removed_from_group' },
  { label: 'User Assigned to App', id: 'okta_user_assigned_to_app' },
  { label: 'User Unassigned from App', id: 'okta_user_unassigned_from_app' },
  { label: 'User App Assignment Updated', id: 'okta_user_app_assignment_updated' },
  { label: 'All User, Group, and App Events', id: 'okta_webhook' },
]

/**
 * The Okta event types a trigger subscribes to, or undefined for an unknown trigger.
 * `okta_webhook` covers every event type the single-event triggers do.
 */
export function getOktaTriggerEventTypes(triggerId: string): string[] | undefined {
  if (triggerId === 'okta_webhook') return Object.values(OKTA_SINGLE_EVENT_TYPES)
  return Object.hasOwn(OKTA_SINGLE_EVENT_TYPES, triggerId)
    ? [OKTA_SINGLE_EVENT_TYPES[triggerId]]
    : undefined
}

/** Credential field shown above the webhook URL. */
export function buildOktaTriggerFields(triggerId: string): SubBlockConfig[] {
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
export function oktaSetupInstructions(eventLabel: string): string {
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
export function buildOktaOutputs(): Record<string, TriggerOutput> {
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
