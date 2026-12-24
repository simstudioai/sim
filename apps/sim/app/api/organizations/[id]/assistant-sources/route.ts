import {
  listAssistantSourcesContract,
  setAssistantSourceContract,
} from '@/lib/api/contracts/assistant-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listSourceAccounts, setSourceAccount } from '@/lib/mothership/sources/application/accounts'

const policy = {
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'assistant-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
}

export const GET = defineInternalJsonRoute({
  ...policy,
  contract: listAssistantSourcesContract,
  operation: listSourceAccounts.operation,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listSourceAccounts,
})

export const PUT = defineInternalJsonRoute({
  ...policy,
  contract: setAssistantSourceContract,
  operation: setSourceAccount.operation,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: setSourceAccount,
  present: ({ account }) => ({ account }),
})
