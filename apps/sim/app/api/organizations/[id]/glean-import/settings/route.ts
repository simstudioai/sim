import {
  getGleanImportSettingsContract,
  updateGleanImportSettingsContract,
} from '@/lib/api/contracts/glean-import'
import {
  gleanImportReadRoutePolicy,
  gleanImportRoutePolicy,
  presentSettings,
} from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import {
  getGleanImportSettings,
  updateGleanImportSettings,
} from '@/lib/glean/import/application/admin'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanImportSettingsContract,
  operation: getGleanImportSettings.operation,
  useCase: getGleanImportSettings,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: presentSettings,
})

export const PATCH = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: updateGleanImportSettingsContract,
  operation: updateGleanImportSettings.operation,
  useCase: updateGleanImportSettings,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    shutoffAt: body.shutoffAt === undefined ? undefined : new Date(body.shutoffAt),
    paused: body.paused,
  }),
  present: presentSettings,
})
