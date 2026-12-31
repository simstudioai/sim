import { resolveAdminOutboxEvent } from '@/lib/admin/outbox/application'
import { adminV1ResolveOutboxEventContract } from '@/lib/api/contracts/v1/admin'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { outboxErrorPolicy, outboxParseOptions } from '@/app/api/v1/admin/outbox/error-policy'

export const dynamic = 'force-dynamic'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ResolveOutboxEventContract,
  operation: resolveAdminOutboxEvent.operation,
  useCase: resolveAdminOutboxEvent,
  errorPolicy: outboxErrorPolicy('Failed to resolve outbox event'),
  parseOptions: outboxParseOptions('Invalid resolve request'),
  mapInput: ({ params, body }) => ({ id: params.id, resolution: body }),
})
