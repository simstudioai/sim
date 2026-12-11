import { listAdminOutboxEvents } from '@/lib/admin/outbox/application'
import { adminV1ListOutboxContract } from '@/lib/api/contracts/v1/admin'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { outboxErrorPolicy, outboxParseOptions } from '@/app/api/v1/admin/outbox/error-policy'

export const dynamic = 'force-dynamic'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListOutboxContract,
  operation: listAdminOutboxEvents.operation,
  useCase: listAdminOutboxEvents,
  headSafe: false,
  errorPolicy: outboxErrorPolicy('Failed to list outbox events'),
  parseOptions: outboxParseOptions('Invalid outbox query'),
  mapInput: ({ query }) => query,
})
