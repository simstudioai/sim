import {
  buildIdentifyReconcileBody,
  buildIdentifyReconcileUrl,
  identifyReconcileOutputs,
  identifyReconcileParams,
  transformIdentifyReconcileResponse,
} from '@/tools/servicenow/identify_reconcile'
import type {
  ServiceNowIdentifyReconcileQueryParams,
  ServiceNowIdentifyReconcileQueryResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const identifyReconcileQueryTool: ToolConfig<
  ServiceNowIdentifyReconcileQueryParams,
  ServiceNowIdentifyReconcileQueryResponse
> = {
  id: 'servicenow_identify_reconcile_query',
  name: 'Simulate ServiceNow Identify and Reconcile',
  description:
    'Preview what the Identification and Reconciliation engine (IRE) would do with a CMDB payload, which CIs it would match, insert, or update, without committing anything to the database. Takes the same payload as ServiceNow Identify and Reconcile CIs.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: identifyReconcileParams,

  request: {
    url: (params) => buildIdentifyReconcileUrl(params, '/api/now/identifyreconcile/query'),
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: buildIdentifyReconcileBody,
  },

  transformResponse: transformIdentifyReconcileResponse,

  outputs: identifyReconcileOutputs,
}
