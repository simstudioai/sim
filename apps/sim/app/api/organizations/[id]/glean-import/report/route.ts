import { getGleanImportReportContract } from '@/lib/api/contracts/glean-import'
import { gleanImportReadRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getGleanImportReport } from '@/lib/glean/import/application/person'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanImportReportContract,
  operation: getGleanImportReport.operation,
  useCase: getGleanImportReport,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: (report) => ({
    report: {
      ...report,
      lastRunCompletedAt: report.lastRunCompletedAt?.toISOString() ?? null,
      availableUntil: report.availableUntil?.toISOString() ?? null,
    },
  }),
})
