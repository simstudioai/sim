import { remindGleanImportMembersContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { remindGleanImportMembers } from '@/lib/glean/import/application/admin'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: remindGleanImportMembersContract,
  operation: remindGleanImportMembers.operation,
  useCase: remindGleanImportMembers,
  mapInput: ({ params, body }) => ({ organizationId: params.id, userIds: body.userIds }),
  present: (result) => result,
})
