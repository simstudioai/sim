import {
  authParams,
  SERVICENOW_CHANGE_WRITE_OUTPUTS,
  SERVICENOW_TOOL_BASE,
} from '@/tools/servicenow/params'
import type {
  ServiceNowChangeRecordWriteResponse,
  ServiceNowCreateChangeParams,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  changeFieldQuery,
  normalizeInstanceUrl,
  transformChangeRecordWrite,
  withQueryString,
} from '@/tools/servicenow/utils'
import type { ToolConfig } from '@/tools/types'

type CreateChangeToolConfig = ToolConfig<
  ServiceNowCreateChangeParams,
  ServiceNowChangeRecordWriteResponse
>

const createChangeParams: CreateChangeToolConfig['params'] = {
  ...authParams,
  values: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Field values to set on the new change, as a JSON object of raw column names (e.g., {"short_description": "Reboot server", "assignment_group": "<group sys_id>"}).',
  },
}

/**
 * `POST /sn_chg_rest/change/{normal|emergency}`. The API documents the field values as query
 * parameters, with no body.
 */
function createChangeRequest(
  changeType: 'normal' | 'emergency'
): CreateChangeToolConfig['request'] {
  return {
    url: (params) =>
      withQueryString(
        `${normalizeInstanceUrl(params.instanceUrl)}/api/sn_chg_rest/change/${changeType}`,
        changeFieldQuery(params.values)
      ),
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params),
  }
}

const createChangeOutputs: CreateChangeToolConfig['outputs'] = {
  sysId: {
    type: 'string',
    description: 'Sys_id of the new change request',
    nullable: true,
  },
  record: {
    type: 'json',
    description:
      'The created change request. Its columns depend on the instance; every field is an object of the form {value, display_value}',
    nullable: true,
  },
  ...SERVICENOW_CHANGE_WRITE_OUTPUTS,
}

export const createNormalChangeTool: CreateChangeToolConfig = {
  id: 'servicenow_create_normal_change',
  name: 'Create ServiceNow Normal Change',
  description:
    "Create one normal change request through the Change Management API, starting from the instance's default normal change record so the normal change model and its state flow apply. Pass field values to set on the new change; read-only and unknown fields are ignored and reported back in ignoredFields.",
  version: '1.0.0',
  effect: 'write',
  ...SERVICENOW_TOOL_BASE,
  params: createChangeParams,
  request: createChangeRequest('normal'),
  transformResponse: transformChangeRecordWrite,
  outputs: createChangeOutputs,
}

export const createEmergencyChangeTool: CreateChangeToolConfig = {
  id: 'servicenow_create_emergency_change',
  name: 'Create ServiceNow Emergency Change',
  description:
    "Create one emergency change request through the Change Management API, starting from the instance's default emergency change record so the emergency change model and its state flow apply. Pass field values to set on the new change; read-only and unknown fields are ignored and reported back in ignoredFields.",
  version: '1.0.0',
  effect: 'write',
  ...SERVICENOW_TOOL_BASE,
  params: createChangeParams,
  request: createChangeRequest('emergency'),
  transformResponse: transformChangeRecordWrite,
  outputs: createChangeOutputs,
}
