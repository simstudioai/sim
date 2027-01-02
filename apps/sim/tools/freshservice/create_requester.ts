import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_PROPERTIES } from '@/tools/freshservice/outputs'
import {
  FRESHSERVICE_REQUESTER_PARAMS,
  requireFreshserviceParams,
} from '@/tools/freshservice/params'
import type {
  FreshserviceCreateRequesterParams,
  FreshserviceRequesterResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceIds,
  freshserviceList,
  freshserviceNumber,
  freshserviceObject,
  freshservicePhone,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateRequesterTool: ToolConfig<
  FreshserviceCreateRequesterParams,
  FreshserviceRequesterResponse
> = {
  id: 'freshservice_create_requester',
  name: 'Freshservice Create Requester',
  description: 'Create a requester. Give an email or a phone number.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...requireFreshserviceParams(FRESHSERVICE_REQUESTER_PARAMS, ['firstName']),
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/requesters'),
    method: 'POST',
    body: (params) => {
      const body = freshserviceBody({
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
      })
      if (!body.primary_email && !body.work_phone_number && !body.mobile_phone_number) {
        throw new Error('Provide primaryEmail, workPhone or mobilePhone')
      }
      return body
    },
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
