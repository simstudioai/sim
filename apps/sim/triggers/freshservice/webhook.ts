import { FreshserviceIcon } from '@/components/icons'
import type { TriggerConfig } from '@/triggers/types'

/** Braces are written as HTML entities so Sim does not read the Freshservice placeholders as its own. */
const SETUP_INSTRUCTIONS = [
  'Choose a long random <strong>Webhook Secret</strong>, enter it above, and deploy this workflow.',
  'In Freshservice, go to <strong>Admin → Workflow Automator</strong> and create a workflow with the event you want, such as <em>Ticket is raised</em>.',
  'Add a <strong>Web Request</strong> node. Set Request Type to <strong>POST</strong> and the endpoint to the <strong>Webhook URL</strong> above.',
  'Set Authentication Type to <strong>API key</strong>. Keep the key as <code>Authorization</code> and paste the same secret as the value.',
  'Set the body to <code>{"event": "ticket_created", "module": "ticket", "id": "&#123;&#123;ticket.id&#125;&#125;"}</code>. Name the event whatever suits you. For a change or problem, use <code>&#123;&#123;change.id&#125;&#125;</code> or <code>&#123;&#123;problem.id&#125;&#125;</code>.',
  'Activate the workflow. To read the full record, pass the <strong>recordId</strong> output to the Freshservice block.',
]
  .map(
    (instruction, index) => `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
  )
  .join('')

/**
 * Freshservice documents no API for registering webhooks, and the body and event of each call are
 * written by the user in Freshservice, so one trigger receives them all.
 */
export const freshserviceWebhookTrigger: TriggerConfig = {
  id: 'freshservice_webhook',
  name: 'Freshservice Webhook',
  provider: 'freshservice',
  description: 'Start a workflow from a Freshservice Workflow Automator rule',
  version: '1.0.0',
  icon: FreshserviceIcon,

  subBlocks: [
    {
      id: 'webhookUrlDisplay',
      title: 'Webhook URL',
      type: 'short-input',
      readOnly: true,
      showCopyButton: true,
      useWebhookUrl: true,
      placeholder: 'Webhook URL will be generated',
      mode: 'trigger',
    },
    {
      id: 'webhookSecret',
      title: 'Webhook Secret',
      type: 'short-input',
      placeholder: 'Enter your webhook secret',
      description: 'Freshservice sends this as the API key of the Web Request node.',
      password: true,
      required: true,
      mode: 'trigger',
    },
    {
      id: 'triggerInstructions',
      title: 'Setup Instructions',
      hideFromPreview: true,
      type: 'text',
      defaultValue: SETUP_INSTRUCTIONS,
      mode: 'trigger',
    },
  ],

  outputs: {
    event: { type: 'string', description: 'Event name from the request body', nullable: true },
    module: {
      type: 'string',
      description: 'Record type from the request body, such as ticket',
      nullable: true,
    },
    recordId: {
      type: 'string',
      description: 'Record ID to pass to Freshservice operations, such as 12',
      nullable: true,
    },
    displayId: {
      type: 'string',
      description: 'Record ID as Freshservice sent it, such as INC-12',
      nullable: true,
    },
    payload: { type: 'json', description: 'Everything in the request body' },
  },

  webhook: { method: 'POST', headers: { 'Content-Type': 'application/json' } },
}
