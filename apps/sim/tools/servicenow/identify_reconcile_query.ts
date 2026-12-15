import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  buildIdentifyReconcileBody,
  buildIdentifyReconcileUrl,
  identifyReconcileOutputs,
  identifyReconcileParams,
  transformIdentifyReconcileResponse,
} from '@/tools/servicenow/identify_reconcile'
import type {
  ServiceNowIdentifyReconcileParams,
  ServiceNowIdentifyReconcileResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const identifyReconcileQueryTool: ToolConfig<
  ServiceNowIdentifyReconcileParams,
  ServiceNowIdentifyReconcileResponse
> = {
  id: 'servicenow_identify_reconcile_query',
  name: 'Simulate ServiceNow Identify and Reconcile',
  description:
    'Preview what the Identification and Reconciliation engine (IRE) would do with a CMDB payload, which CIs it would match, insert, or update, without committing anything to the database. Takes the same payload as ServiceNow Identify and Reconcile CIs.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: identifyReconcileParams,

  request: {
    url: (params) => buildIdentifyReconcileUrl(params, '/api/now/identifyreconcile/query'),
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: buildIdentifyReconcileBody,
  },

  transformResponse: transformIdentifyReconcileResponse,

  outputs: {
    ...identifyReconcileOutputs,
    errorCount: {
      type: 'number',
      description:
        'Errors the reconciliation would hit across every item and relation. ServiceNow answers 200 even when a CI would be rejected, so check this before committing the payload.',
    },
  },
}
