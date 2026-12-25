import { WebhookIcon } from '@/components/icons'
import type { BlockConfig } from '@/blocks/types'

export const WebhookRequestBlock: BlockConfig = {
  type: 'webhook_request',
  name: 'Webhook',
  description: 'Send a webhook request',
  longDescription:
    'Send an HTTP POST request to a webhook URL with automatic webhook headers. Optionally sign the payload with HMAC-SHA256 for secure webhook delivery.',
  docsLink: 'https://docs.sim.ai/workflows/blocks/webhook',
  category: 'blocks',
  bgColor: '#10B981',
  icon: WebhookIcon,
  canvasPresentation: {
    defaultTitle: 'Webhook',
    sentences: {
      default: [
        { text: 'Post', field: 'body', core: true },
        { text: 'to', field: 'url', core: true },
      ],
    },
  },
  subBlocks: [
    {
      id: 'url',
      title: 'Webhook URL',
      type: 'short-input',
      placeholder: 'https://example.com/webhook',
      required: true,
    },
    {
      id: 'body',
      title: 'Payload',
      type: 'code',
      placeholder: 'Enter JSON payload...',
      language: 'json',
    },
    {
      id: 'secret',
      title: 'Signing Secret',
      type: 'short-input',
      placeholder: 'Optional: Secret for HMAC signature',
      password: true,
      connectionDroppable: false,
    },
    {
      id: 'headers',
      title: 'Additional Headers',
      type: 'table',
      columns: ['Key', 'Value'],
      description: 'Optional custom headers to include with the webhook request',
    },
  ],
  tools: {
    access: ['webhook_request'],
  },
  inputs: {
    url: { type: 'string', description: 'Webhook URL to send the request to' },
    body: { type: 'json', description: 'JSON payload to send' },
    secret: { type: 'string', description: 'Optional secret for HMAC-SHA256 signature' },
    headers: { type: 'json', description: 'Optional additional headers' },
  },
  outputs: {
    data: { type: 'json', description: 'Response data from the webhook endpoint' },
    status: { type: 'number', description: 'HTTP status code' },
    headers: { type: 'json', description: 'Response headers' },
  },
}
