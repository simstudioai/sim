import type { SubBlockConfig } from '@/blocks/types'
import type { TriggerOutput } from '@/triggers/types'

/** Trigger IDs mapped to the Monaco event key each one subscribes to. */
const MONACO_TRIGGER_EVENTS: Readonly<Record<string, string>> = {
  monaco_deal_created: 'deal.created',
  monaco_deal_stage_changed: 'deal.stage_changed',
  monaco_deal_won: 'deal.won',
  monaco_deal_field_changed: 'deal.field_changed',
  monaco_account_created: 'account.created',
  monaco_account_field_changed: 'account.field_changed',
  monaco_contact_created: 'contact.created',
  monaco_contact_field_changed: 'contact.field_changed',
  monaco_meeting_booked: 'meeting.booked',
  monaco_meeting_transcript_ready: 'meeting.transcript_ready',
  monaco_task_created: 'task.created',
  monaco_task_updated: 'task.updated',
  monaco_message_received: 'message.received',
  monaco_message_sent: 'message.sent',
  monaco_sequence_replied: 'sequence.replied',
  monaco_tag_added: 'tag.added',
  monaco_tag_removed: 'tag.removed',
  monaco_linkedin_connection_made: 'linkedin.connection_made',
}

/** Options of the trigger type dropdown, shared by every Monaco trigger. */
export const monacoTriggerOptions = [
  { label: 'Deal Created', id: 'monaco_deal_created' },
  { label: 'Deal Stage Changed', id: 'monaco_deal_stage_changed' },
  { label: 'Deal Won', id: 'monaco_deal_won' },
  { label: 'Deal Field Changed', id: 'monaco_deal_field_changed' },
  { label: 'Account Created', id: 'monaco_account_created' },
  { label: 'Account Field Changed', id: 'monaco_account_field_changed' },
  { label: 'Contact Created', id: 'monaco_contact_created' },
  { label: 'Contact Field Changed', id: 'monaco_contact_field_changed' },
  { label: 'Meeting Booked', id: 'monaco_meeting_booked' },
  { label: 'Meeting Transcript Ready', id: 'monaco_meeting_transcript_ready' },
  { label: 'Task Created', id: 'monaco_task_created' },
  { label: 'Task Updated', id: 'monaco_task_updated' },
  { label: 'Message Received', id: 'monaco_message_received' },
  { label: 'Message Sent', id: 'monaco_message_sent' },
  { label: 'Sequence Replied', id: 'monaco_sequence_replied' },
  { label: 'Tag Added', id: 'monaco_tag_added' },
  { label: 'Tag Removed', id: 'monaco_tag_removed' },
  { label: 'LinkedIn Connection Made', id: 'monaco_linkedin_connection_made' },
]

/** The Monaco event key a trigger listens for, or undefined for an unknown trigger. */
export function getMonacoTriggerEvent(triggerId: string): string | undefined {
  return Object.hasOwn(MONACO_TRIGGER_EVENTS, triggerId)
    ? MONACO_TRIGGER_EVENTS[triggerId]
    : undefined
}

interface MonacoTriggerFieldOptions {
  /** Offer the stage and pipeline filters of `deal.stage_changed`. */
  stage?: boolean
  /** Ask for the field that `*.field_changed` events must name. */
  field?: boolean
  /** Offer to include custom fields, which Monaco leaves out of payloads by default. */
  customFields?: boolean
}

/** Credential and event filter fields shown above the webhook URL. */
export function buildMonacoTriggerFields(
  triggerId: string,
  options: MonacoTriggerFieldOptions = {}
): SubBlockConfig[] {
  const condition = { field: 'selectedTriggerId', value: triggerId }
  const fields: SubBlockConfig[] = [
    {
      id: 'triggerCredentials',
      title: 'Monaco Account',
      type: 'oauth-input',
      description:
        'Sim creates the Monaco webhook with this API key and deletes it when the workflow is undeployed.',
      serviceId: 'monaco',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      placeholder: 'Select Monaco credential',
      required: true,
      mode: 'trigger',
      condition,
    },
  ]
  if (options.field) {
    fields.push({
      id: 'triggerField',
      title: 'Field',
      type: 'short-input',
      placeholder: 'status or custom_field_<id>',
      description: 'Key of the field to watch. Use Get Field Schemas to find field keys.',
      required: true,
      mode: 'trigger',
      condition,
    })
  }
  if (options.stage) {
    fields.push(
      {
        id: 'triggerStage',
        title: 'Stage',
        type: 'short-input',
        placeholder: 'Defaults to any stage',
        description:
          'Only fire when a deal moves to this stage key from List Pipelines. Without a pipeline ID, it matches deals in the default pipeline.',
        mode: 'trigger',
        condition,
      },
      {
        id: 'triggerPipelineId',
        title: 'Pipeline ID',
        type: 'short-input',
        placeholder: 'Defaults to any pipeline',
        description: 'Only fire for deals in this pipeline.',
        mode: 'trigger',
        condition,
      }
    )
  }
  if (options.customFields) {
    fields.push({
      id: 'triggerCustomFieldIds',
      title: 'Custom Field IDs',
      type: 'short-input',
      placeholder: 'Comma-separated custom field IDs',
      description:
        'Custom fields to include in the payload, by the custom_field_settings ID from Get Field Schemas. Monaco sends none by default.',
      mode: 'trigger',
      condition,
    })
  }
  return fields
}

/** Setup steps shown in the trigger panel. Sim registers the webhook, so the user only picks a key. */
export function monacoSetupInstructions(eventLabel: string): string {
  const instructions = [
    'Select a saved Monaco API key above, or add one. Create keys in Monaco under <strong>Settings &gt; API Keys</strong>.',
    `Deploy the workflow. Sim creates a Monaco webhook for <strong>${eventLabel}</strong>, verifies the signature of every delivery, and deletes the webhook when the workflow is undeployed.`,
  ]

  return instructions
    .map(
      (instruction, index) =>
        `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
    )
    .join('')
}

/** Monaco documents the envelope for every event, but the shape of `data` only for some. */
function buildMonacoEnvelopeOutputs(data: TriggerOutput): Record<string, TriggerOutput> {
  return {
    eventId: { type: 'string', description: 'Event ID, the same across retries' },
    eventType: { type: 'string', description: 'Monaco event key, e.g. deal.stage_changed' },
    version: {
      type: 'number',
      description:
        'Version of the changed record. It increases with every change, so a lower version is an older event',
      nullable: true,
    },
    occurredAt: { type: 'string', description: 'When the event occurred (ISO 8601)' },
    data,
    payload: { type: 'json', description: 'Complete Monaco webhook payload' },
  }
}

/** Outputs of events about a whole record, whose fields Monaco does not document. */
export function buildMonacoRecordOutputs(): Record<string, TriggerOutput> {
  return buildMonacoEnvelopeOutputs({
    type: 'json',
    description: 'The record the event is about; update events also carry a changes diff',
  })
}

/** Outputs of `meeting.booked`. */
export function buildMonacoMeetingBookedOutputs(): Record<string, TriggerOutput> {
  return buildMonacoEnvelopeOutputs({
    type: 'json',
    description:
      'The booked meeting, with meeting_id, external_domain, account_icp_id (null until an account holds the domain), attendee_emails, and received_at. Fires once per external domain',
  })
}

/** Outputs of `message.received` and `message.sent`, which carry a List Messages row. */
export function buildMonacoMessageOutputs(): Record<string, TriggerOutput> {
  return buildMonacoEnvelopeOutputs({
    message: {
      conversation_id: {
        type: 'string',
        description: 'Conversation ID; pass it to Get Conversation for the full thread',
      },
      channel: { type: 'string', description: 'Message channel' },
      direction: { type: 'string', description: 'Message direction' },
      subject: { type: 'string', description: 'Message subject', nullable: true },
      preview: { type: 'string', description: 'Short preview, never the full body' },
      timestamp: { type: 'string', description: 'When the message was sent (ISO 8601)' },
      contact_id: { type: 'string', description: 'Contact ID', nullable: true },
      account_id: { type: 'string', description: 'Account ID', nullable: true },
    },
  })
}

/** Outputs of `sequence.replied`. */
export function buildMonacoReplyOutputs(): Record<string, TriggerOutput> {
  return buildMonacoEnvelopeOutputs({
    reply: {
      sequence_id: { type: 'string', description: 'Sequence the contact replied to' },
      campaign_id: { type: 'string', description: 'Campaign ID', nullable: true },
      contact_id: {
        type: 'string',
        description: 'Contact who replied; use List Messages to read the reply',
        nullable: true,
      },
      account_id: { type: 'string', description: 'Account ID', nullable: true },
      user_id: { type: 'string', description: 'User who owns the sequence', nullable: true },
      sentiment: {
        type: 'string',
        description: 'positive, neutral, or negative; null when Monaco did not classify the reply',
        nullable: true,
      },
    },
  })
}

/** Outputs of `tag.added` and `tag.removed`. */
export function buildMonacoTagOutputs(): Record<string, TriggerOutput> {
  return buildMonacoEnvelopeOutputs({
    tag: {
      id: { type: 'string', description: 'Tag ID' },
      name: { type: 'string', description: 'Tag name' },
      entity_type: { type: 'string', description: 'contact or account' },
      entity_id: { type: 'string', description: 'ID of the tagged contact or account' },
    },
  })
}
