import { FamulorIcon } from '@/components/icons'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

const setupInstructions = [
  'Choose how the webhook is registered. <strong>Automatic</strong>: select a saved Famulor API key of a workspace owner or admin; Sim creates the signed Famulor webhook subscription when you deploy and deletes it when you undeploy.',
  '<strong>Manual</strong>: leave the account empty and register the webhook URL above yourself with <code>POST /api/v1/webhooks</code> (or the Famulor CLI, MCP, or SDK), passing the same signing secret.',
  'Enter a signing secret of 16 to 256 characters. Famulor signs every delivery with HMAC-SHA256 over the raw body in the <code>X-Famulor-Signature: sha256=&lt;hex&gt;</code> header, and Sim rejects deliveries whose signature does not match.',
  'The trigger fires for <code>call.completed</code> events of every assistant in the workspace. Filter on <code>assistantId</code> to react to one assistant.',
]
  .map(
    (instruction, index) => `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
  )
  .join('')

export const famulorCallCompletedTrigger: TriggerConfig = {
  id: 'famulor_call_completed',
  name: 'Famulor Call Completed',
  provider: 'famulor',
  description: 'Trigger workflow when a Famulor call completes (signed call.completed webhook)',
  version: '1.0.0',
  icon: FamulorIcon,

  subBlocks: [
    {
      id: 'triggerCredentials',
      title: 'Famulor Account',
      type: 'oauth-input',
      description:
        'Optional. With a saved Famulor API key of a workspace owner or admin, Sim registers and removes the signed webhook subscription automatically.',
      serviceId: 'famulor',
      credentialKind: 'service-account',
      placeholder: 'Select Famulor credential (optional)',
      required: false,
      mode: 'trigger',
    },
    ...buildTriggerSubBlocks({
      triggerId: 'famulor_call_completed',
      triggerOptions: [{ label: 'Call Completed', id: 'famulor_call_completed' }],
      setupInstructions,
      extraFields: [
        {
          id: 'webhookSecret',
          title: 'Signing Secret',
          type: 'short-input',
          placeholder: 'Enter a signing secret (16 to 256 characters)',
          description:
            'Secret used to sign and verify deliveries. Required for automatic registration.',
          password: true,
          required: true,
          mode: 'trigger',
        },
      ],
    }),
  ],

  outputs: {
    event: { type: 'string', description: 'Event name, call.completed' },
    timestamp: { type: 'string', description: 'Time the event was sent' },
    callId: { type: 'string', description: 'ID of the completed call' },
    assistantId: { type: 'string', description: 'Assistant that handled the call' },
    tenantId: { type: 'string', description: 'Famulor workspace ID' },
    direction: { type: 'string', description: 'inbound, outbound, or web' },
    status: { type: 'string', description: 'Final call status' },
    durationSec: { type: 'number', description: 'Call duration in seconds' },
    transcript: { type: 'json', description: 'Transcript {items, order_version}' },
    collected: { type: 'json', description: 'Data collected during the call' },
    variables: { type: 'json', description: 'Post-call variables' },
    inputVariables: { type: 'json', description: 'Variables passed before the call started' },
    analysis: {
      type: 'json',
      description: 'Post-call analysis {summary, sentiment, success, success_reason}',
    },
    qaScorecard: { type: 'json', description: 'AI QA scorecard result, or null' },
    failure: {
      type: 'json',
      description: 'Failure guidance when an outbound call did not connect',
    },
    data: { type: 'json', description: 'Full event data object' },
  },

  webhook: { method: 'POST', headers: { 'Content-Type': 'application/json' } },
}
