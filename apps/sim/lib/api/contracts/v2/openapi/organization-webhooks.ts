import {
  documentedSchema,
  FULL_SET_LIST,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  v2CreateOrganizationWebhookContract,
  v2DeleteOrganizationWebhookContract,
  v2GetOrganizationWebhookContract,
  v2ListOrganizationWebhookDeliveriesContract,
  v2ListOrganizationWebhooksContract,
  v2RedeliverOrganizationWebhookContract,
  v2RotateOrganizationWebhookSecretContract,
  v2UpdateOrganizationWebhookContract,
} from '@/lib/api/contracts/v2/organization-webhooks'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'

const TIMESTAMP = '2026-06-01T09:00:00.000Z'
const ACCESS =
  'Requires organization Admin access, or an organization API key with `webhooks:manage`.'
const GUIDE = 'See the [organization webhooks guide](/api-reference/organization-webhooks).'

const WEBHOOK_EXAMPLE = {
  id: 'webhook-123',
  url: 'https://approvals.example.com/sim-events',
  description: 'Approval automation',
  eventTypes: ['access_request.created', 'access_request.resolved'],
  enabled: true,
  disabledReason: null,
  disabledAt: null,
  failingSince: null,
  lastSuccessAt: TIMESTAMP,
  secretRotatedAt: null,
  previousSecretExpiresAt: null,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
}
const SECRET_EXAMPLE = 'whsec_example'
const DELIVERY_EXAMPLE = {
  id: 'delivery-123',
  eventId: 'evt_4b1e8f2a9c3d4e5f8a7b6c5d4e3f2a1b',
  eventType: 'access_request.created',
  status: 'failed',
  attempts: 11,
  nextAttemptAt: null,
  expiresAt: TIMESTAMP,
  lastAttemptAt: TIMESTAMP,
  lastResponseStatus: 503,
  lastError: 'The endpoint responded with HTTP 503',
  completedAt: TIMESTAMP,
  redeliveryOfId: null,
  createdAt: TIMESTAMP,
}

export const organizationWebhookOpenApiRoutes = [
  defineOpenApiRoute(
    v2ListOrganizationWebhooksContract,
    {
      applicationOperation: organizationWebhookOperations.list,
      operationId: 'listOrganizationWebhooks',
      summary: 'List organization webhooks',
      description: `List the organization's webhook endpoints. Signing secrets are never returned. ${ACCESS} ${FULL_SET_LIST} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Every webhook endpoint of the organization.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListOrganizationWebhooksContract.params,
        'ListOrganizationWebhooksParams',
        'List organization webhooks parameters',
        'Organization identifier.'
      ),
      query: v2ListOrganizationWebhooksContract.query,
      response: documentedSchema(
        v2ListOrganizationWebhooksContract.response.schema,
        'ListOrganizationWebhooksResponse',
        'List organization webhooks response',
        'Every webhook endpoint of the organization.',
        [{ data: [WEBHOOK_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateOrganizationWebhookContract,
    {
      applicationOperation: organizationWebhookOperations.create,
      operationId: 'createOrganizationWebhook',
      summary: 'Create organization webhook',
      description: `Register an endpoint to receive signed organization events; an organization can register at most 10 (\`409\` past that). The hosted service requires HTTPS to a public address; self-hosted deployments may also allow operator-allowlisted hosts over plain HTTP. Endpoints must answer within 5 seconds. The signing secret is returned only here and by Rotate organization webhook secret. ${ACCESS} Requires the Enterprise plan. ${GUIDE} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The endpoint and its signing secret.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2CreateOrganizationWebhookContract.params,
        'CreateOrganizationWebhookParams',
        'Create organization webhook parameters',
        'Organization identifier.'
      ),
      query: v2CreateOrganizationWebhookContract.query,
      body: documentedSchema(
        v2CreateOrganizationWebhookContract.body,
        'CreateOrganizationWebhookBody',
        'Create organization webhook body',
        'Endpoint URL, the event types it receives, and an optional description.',
        [
          {
            url: 'https://approvals.example.com/sim-events',
            eventTypes: ['access_request.created', 'access_request.resolved'],
            description: 'Approval automation',
          },
        ]
      ),
      response: documentedSchema(
        v2CreateOrganizationWebhookContract.response.schema,
        'CreateOrganizationWebhookResponse',
        'Create organization webhook response',
        'The endpoint and its signing secret.',
        [{ data: { ...WEBHOOK_EXAMPLE, lastSuccessAt: null, secret: SECRET_EXAMPLE } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationWebhookContract,
    {
      applicationOperation: organizationWebhookOperations.read,
      operationId: 'getOrganizationWebhook',
      summary: 'Get organization webhook',
      description: `Get one of the organization's webhook endpoints, including whether it is failing or turned off. ${ACCESS} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The webhook endpoint.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetOrganizationWebhookContract.params,
        'GetOrganizationWebhookParams',
        'Get organization webhook parameters',
        'Organization and webhook endpoint identifiers.'
      ),
      query: v2GetOrganizationWebhookContract.query,
      response: documentedSchema(
        v2GetOrganizationWebhookContract.response.schema,
        'GetOrganizationWebhookResponse',
        'Get organization webhook response',
        'The webhook endpoint.',
        [{ data: WEBHOOK_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateOrganizationWebhookContract,
    {
      applicationOperation: organizationWebhookOperations.update,
      operationId: 'updateOrganizationWebhook',
      summary: 'Update organization webhook',
      description: `Change an endpoint's URL, event types or description, or turn it off or on. Omitted fields remain unchanged. Turning it off cancels its pending deliveries. ${ACCESS} Every change except turning it off requires the Enterprise plan. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The updated webhook endpoint.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2UpdateOrganizationWebhookContract.params,
        'UpdateOrganizationWebhookParams',
        'Update organization webhook parameters',
        'Organization and webhook endpoint identifiers.'
      ),
      query: v2UpdateOrganizationWebhookContract.query,
      body: documentedSchema(
        v2UpdateOrganizationWebhookContract.body,
        'UpdateOrganizationWebhookBody',
        'Update organization webhook body',
        'The fields to change.',
        [{ enabled: true }]
      ),
      response: documentedSchema(
        v2UpdateOrganizationWebhookContract.response.schema,
        'UpdateOrganizationWebhookResponse',
        'Update organization webhook response',
        'The updated webhook endpoint.',
        [{ data: WEBHOOK_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteOrganizationWebhookContract,
    {
      applicationOperation: organizationWebhookOperations.delete,
      operationId: 'deleteOrganizationWebhook',
      summary: 'Delete organization webhook',
      description: `Permanently delete an endpoint and its delivery history. Pending deliveries to it stop. ${ACCESS} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Acknowledgement that the endpoint was deleted.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2DeleteOrganizationWebhookContract.params,
        'DeleteOrganizationWebhookParams',
        'Delete organization webhook parameters',
        'Organization and webhook endpoint identifiers.'
      ),
      query: v2DeleteOrganizationWebhookContract.query,
      response: documentedSchema(
        v2DeleteOrganizationWebhookContract.response.schema,
        'DeleteOrganizationWebhookResponse',
        'Delete organization webhook response',
        'Acknowledgement that the endpoint was deleted.',
        [{ data: { id: 'webhook-123', deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RotateOrganizationWebhookSecretContract,
    {
      applicationOperation: organizationWebhookOperations.rotateSecret,
      operationId: 'rotateOrganizationWebhookSecret',
      summary: 'Rotate organization webhook secret',
      description: `Replace an endpoint's signing secret and return the new one; allowed without the Enterprise plan, since it sends nothing. For 24 hours deliveries carry a signature from each secret, so receivers can switch over; set \`expirePreviousNow\` to stop using the old secret at once. Rotating again drops the older secret. ${ACCESS} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The endpoint and its new signing secret.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2RotateOrganizationWebhookSecretContract.params,
        'RotateOrganizationWebhookSecretParams',
        'Rotate organization webhook secret parameters',
        'Organization and webhook endpoint identifiers.'
      ),
      query: v2RotateOrganizationWebhookSecretContract.query,
      body: documentedSchema(
        v2RotateOrganizationWebhookSecretContract.body,
        'RotateOrganizationWebhookSecretBody',
        'Rotate organization webhook secret body',
        'Whether the old secret stops signing at once. May be empty.',
        [{}, { expirePreviousNow: true }]
      ),
      response: documentedSchema(
        v2RotateOrganizationWebhookSecretContract.response.schema,
        'RotateOrganizationWebhookSecretResponse',
        'Rotate organization webhook secret response',
        'The endpoint and its new signing secret.',
        [
          {
            data: {
              ...WEBHOOK_EXAMPLE,
              secretRotatedAt: TIMESTAMP,
              previousSecretExpiresAt: TIMESTAMP,
              secret: SECRET_EXAMPLE,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationWebhookDeliveriesContract,
    {
      applicationOperation: organizationWebhookOperations.listDeliveries,
      operationId: 'listOrganizationWebhookDeliveries',
      summary: 'List organization webhook deliveries',
      description: `List an endpoint's deliveries, newest first by default, with each one's attempts and last result. Deliveries are kept for 30 days. ${ACCESS} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of deliveries.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2ListOrganizationWebhookDeliveriesContract.params,
        'ListOrganizationWebhookDeliveriesParams',
        'List organization webhook deliveries parameters',
        'Organization and webhook endpoint identifiers.'
      ),
      query: documentedSchema(
        v2ListOrganizationWebhookDeliveriesContract.query,
        'ListOrganizationWebhookDeliveriesQuery',
        'List organization webhook deliveries query',
        'Status filter, sorting and pagination controls.'
      ),
      response: documentedSchema(
        v2ListOrganizationWebhookDeliveriesContract.response.schema,
        'ListOrganizationWebhookDeliveriesResponse',
        'List organization webhook deliveries response',
        'A page of deliveries.',
        [{ data: [DELIVERY_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RedeliverOrganizationWebhookContract,
    {
      applicationOperation: organizationWebhookOperations.redeliver,
      operationId: 'redeliverOrganizationWebhook',
      summary: 'Redeliver organization webhook',
      description: `Send a delivery's event to its endpoint again, as a new delivery with the same event \`id\` and a fresh 24 hours of retries. Returns \`409\` while the endpoint is turned off or the event already has a pending delivery to it. ${ACCESS} Requires the Enterprise plan. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The new delivery.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2RedeliverOrganizationWebhookContract.params,
        'RedeliverOrganizationWebhookParams',
        'Redeliver organization webhook parameters',
        'Organization, webhook endpoint and delivery identifiers.'
      ),
      query: v2RedeliverOrganizationWebhookContract.query,
      body: documentedSchema(
        v2RedeliverOrganizationWebhookContract.body,
        'RedeliverOrganizationWebhookBody',
        'Redeliver organization webhook body',
        'An empty JSON object, or no body.'
      ),
      response: documentedSchema(
        v2RedeliverOrganizationWebhookContract.response.schema,
        'RedeliverOrganizationWebhookResponse',
        'Redeliver organization webhook response',
        'The new delivery.',
        [
          {
            data: {
              ...DELIVERY_EXAMPLE,
              id: 'delivery-456',
              status: 'pending',
              attempts: 0,
              nextAttemptAt: TIMESTAMP,
              lastAttemptAt: null,
              lastResponseStatus: null,
              lastError: null,
              completedAt: null,
              redeliveryOfId: 'delivery-123',
            },
          },
        ]
      ),
    }
  ),
] as const
