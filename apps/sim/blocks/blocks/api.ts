import { ApiIcon } from '@/components/icons'
import type { BlockConfig } from '@/blocks/types'
import { IntegrationType } from '@/blocks/types'

export const ApiBlock: BlockConfig = {
  type: 'api',
  name: 'API',
  description: 'Use any API',
  longDescription:
    'This is a core workflow block. Connect to any external API with support for all standard HTTP methods and customizable request parameters. Configure headers, query parameters, and request bodies. Standard headers (User-Agent, Accept, Cache-Control, etc.) are automatically included.',
  docsLink: 'https://docs.sim.ai/workflows/blocks/api',
  bestPractices: `
  - Curl the endpoint yourself before filling out the API block to make sure it's working IF you have the necessary authentication headers. Clarify with the user if you need any additional headers.
  `,
  category: 'blocks',
  integrationType: IntegrationType.DevOps,
  bgColor: '#2F55FF',
  icon: ApiIcon,
  canvasPresentation: {
    defaultTitle: 'API',
    sentences: {
      default: [
        { text: 'Send', field: 'method', after: 'request to', core: true },
        { field: 'url', core: true },
        { text: ', with body', field: 'body' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'url',
      title: 'URL',
      type: 'short-input',
      placeholder: 'Enter URL',
      required: true,
    },
    {
      id: 'method',
      title: 'Method',
      type: 'dropdown',
      required: true,
      options: [
        { label: 'GET', id: 'GET' },
        { label: 'POST', id: 'POST' },
        { label: 'PUT', id: 'PUT' },
        { label: 'DELETE', id: 'DELETE' },
        { label: 'PATCH', id: 'PATCH' },
      ],
      defaultValue: 'GET',
    },
    {
      id: 'params',
      title: 'Query Params',
      type: 'table',
      columns: ['Key', 'Value'],
    },
    {
      id: 'headers',
      title: 'Headers',
      type: 'table',
      columns: ['Key', 'Value'],
      description:
        'Custom headers (standard headers like User-Agent, Accept, etc. are added automatically)',
    },
    {
      id: 'body',
      title: 'Body',
      type: 'code',
      language: 'json',
      placeholder: 'Enter JSON...',
      wandConfig: {
        enabled: true,
        maintainHistory: true,
        prompt: `You are an expert JSON programmer.
Generate ONLY the raw JSON object based on the user's request.
The output MUST be a single, valid JSON object, starting with { and ending with }.

Current body: {context}

Do not include any explanations, markdown formatting, or other text outside the JSON object.

You have access to the following variables you can use to generate the JSON body:
- 'params' (object): Contains input parameters derived from the JSON schema. Access these directly using the parameter name wrapped in angle brackets, e.g., '<paramName>'. Do NOT use 'params.paramName'.
- 'environmentVariables' (object): Contains environment variables. Reference these using the double curly brace syntax: '{{ENV_VAR_NAME}}'. Do NOT use 'environmentVariables.VAR_NAME' or env.

Example:
{
  "name": "<block.agent.response.content>",
  "age": <block.function.output.age>,
  "success": true
}`,
        placeholder: 'Describe the API request body you need...',
        generationType: 'json-object',
      },
    },
    {
      id: 'timeout',
      title: 'Timeout (ms)',
      type: 'short-input',
      placeholder: '300000',
      description:
        'Request timeout in milliseconds (default: 300000 = 5 minutes, max: 600000 = 10 minutes)',
      mode: 'advanced',
    },
    {
      id: 'retries',
      title: 'Request retries',
      type: 'short-input',
      placeholder: '0',
      description:
        'Times to resend the HTTP request within one run of this block (default: 0, max: 10), only after a timeout, a connection reset, a 429 or a 5xx response, and only for GET, HEAD, PUT and DELETE unless Retry non-idempotent methods is on. A host that does not resolve or refuses the connection, and any other 4xx, fail at once. Separate from the block retry setting, which reruns the whole block, these request retries included, after any failure.',
      mode: 'advanced',
    },
    {
      id: 'retryDelayMs',
      title: 'Request retry delay (ms)',
      type: 'short-input',
      placeholder: '500',
      description:
        'Wait before the first request retry in milliseconds (default: 500); it doubles each retry, with jitter, up to the max request retry delay. Not the block retry wait between tries.',
      mode: 'advanced',
    },
    {
      id: 'retryMaxDelayMs',
      title: 'Max request retry delay (ms)',
      type: 'short-input',
      placeholder: '30000',
      description:
        'Longest wait between request retries in milliseconds (default: 30000). A Retry-After header asking for longer ends the retries.',
      mode: 'advanced',
    },
    {
      id: 'retryNonIdempotent',
      title: 'Retry non-idempotent methods',
      type: 'switch',
      description:
        'Also resend POST, PATCH and other non-idempotent requests on request retries (may create duplicates).',
      mode: 'advanced',
    },
    {
      id: 'redirectPolicyVersion',
      title: 'Redirect policy version',
      type: 'short-input',
      defaultValue: 'standard-v1',
      hidden: true,
    },
    {
      id: 'sendCredentialsOnCrossOriginRedirect',
      title: 'Send credentials on cross-origin redirects',
      type: 'switch',
      defaultValue: true,
      description:
        'Forward credential-bearing headers when a redirect changes scheme, host, or port. Enabled by default for compatibility; disable it when redirected destinations should not receive the same credentials.',
      mode: 'advanced',
    },
    {
      id: 'proxyUrl',
      title: 'Proxy URL',
      type: 'short-input',
      placeholder: 'http://user:pass@proxy.host:port or {{PROXY_URL}}',
      description:
        'Optional. Route this request through an http:// proxy (e.g. a residential proxy). Must be http://; the proxy host must be publicly reachable. Keep credentials in an environment variable and reference it like {{PROXY_URL}}.',
      mode: 'advanced',
    },
  ],
  tools: {
    access: ['http_request'],
  },
  inputs: {
    url: { type: 'string', description: 'Request URL' },
    method: { type: 'string', description: 'HTTP method' },
    headers: { type: 'json', description: 'Request headers' },
    body: { type: 'json', description: 'Request body data' },
    params: { type: 'json', description: 'URL query parameters' },
    timeout: { type: 'number', description: 'Request timeout in milliseconds' },
    retries: {
      type: 'number',
      description:
        'Times to resend the HTTP request after a timeout, connection reset, 429 or 5xx (not the block retry setting)',
    },
    retryDelayMs: { type: 'number', description: 'Wait before the first request retry in ms' },
    retryMaxDelayMs: {
      type: 'number',
      description: 'Longest wait between request retries in ms',
    },
    retryNonIdempotent: {
      type: 'boolean',
      description: 'Also resend POST, PATCH and other non-idempotent requests on request retries',
    },
    redirectPolicyVersion: {
      type: 'string',
      description: 'Persisted redirect-policy compatibility version',
    },
    sendCredentialsOnCrossOriginRedirect: {
      type: 'boolean',
      description: 'Send credential-bearing headers on redirects to a different origin',
    },
    proxyUrl: {
      type: 'string',
      description: 'Optional http:// proxy URL to route the request through',
    },
  },
  outputs: {
    data: {
      type: 'json',
      description: 'API response data (JSON, text, or other formats)',
      mayBeText: true,
    },
    status: { type: 'number', description: 'HTTP status code (200, 404, 500, etc.)' },
    headers: { type: 'json', description: 'HTTP response headers as key-value pairs' },
  },
}
