import { requeueAdminOutboxEvent } from '@/lib/admin/outbox/application'
import { adminV1RequeueOutboxEventContract } from '@/lib/api/contracts/v1/admin'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { outboxErrorPolicy, outboxParseOptions } from '@/app/api/v1/admin/outbox/error-policy'

export const dynamic = 'force-dynamic'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1RequeueOutboxEventContract,
  operation: requeueAdminOutboxEvent.operation,
  useCase: requeueAdminOutboxEvent,
  errorPolicy: outboxErrorPolicy('Failed to requeue outbox event'),
  parseOptions: outboxParseOptions('Invalid event ID'),
  mapInput: ({ params }) => params,
})
