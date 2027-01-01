import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_REQUESTER_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceRequesterResponse,
  FreshserviceUpdateRequesterParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceIds,
  freshserviceList,
  freshserviceNumber,
  freshserviceObject,
  freshservicePhone,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateRequesterTool: ToolConfig<
  FreshserviceUpdateRequesterParams,
  FreshserviceRequesterResponse
> = {
  id: 'freshservice_update_requester',
  name: 'Freshservice Update Requester',
  description: 'Change the fields of a requester. Fields left out stay as they are.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    requesterId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Requester ID',
    },
    ...FRESHSERVICE_REQUESTER_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/requesters/${freshserviceId(params.requesterId, 'requesterId')}`
      ),
    method: 'PUT',
    body: (params) =>
      freshserviceBody({
        first_name: params.firstName,
        last_name: params.lastName,
        job_title: params.jobTitle,
        primary_email: params.primaryEmail?.trim(),
        secondary_emails: freshserviceList(params.secondaryEmails, 'secondaryEmails'),
        work_phone_number: freshservicePhone(params.workPhone),
        mobile_phone_number: freshservicePhone(params.mobilePhone),
        department_ids: freshserviceIds(params.departmentIds, 'departmentIds'),
        can_see_all_tickets_from_associated_departments: params.canSeeDepartmentTickets,
        reporting_manager_id: freshserviceNumber(params.reportingManagerId, 'reportingManagerId'),
        location_id: freshserviceNumber(params.locationId, 'locationId'),
        time_zone: params.timeZone,
        time_format: params.timeFormat,
        language: params.language,
        address: params.address,
        background_information: params.backgroundInformation,
        vip_user: params.vipUser,
        external_id: params.externalId,
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { requester: mapFreshservice(data.requester, FRESHSERVICE_REQUESTER_PROPERTIES) },
    }
  },
  outputs: {
    requester: {
      type: 'object',
      description: 'The requester',
      properties: FRESHSERVICE_REQUESTER_PROPERTIES,
    },
  },
}
