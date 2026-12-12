import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_PROPERTIES } from '@/tools/freshservice/outputs'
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
    firstName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First name',
    },
    lastName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last name',
    },
    jobTitle: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job title',
    },
    primaryEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address',
    },
    secondaryEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated other email addresses',
    },
    workPhone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Work phone number',
    },
    mobilePhone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Mobile phone number',
    },
    departmentIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated department IDs',
    },
    reportingManagerId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of their manager',
    },
    locationId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Location ID',
    },
    timeZone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Time zone, such as Eastern Time (US & Canada)',
    },
    language: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Language code, such as en',
    },
    address: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Address',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom field values by field name',
    },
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
        secondary_emails: freshserviceList(params.secondaryEmails),
        work_phone_number: params.workPhone,
        mobile_phone_number: params.mobilePhone,
        department_ids: freshserviceIds(params.departmentIds, 'departmentIds'),
        reporting_manager_id: freshserviceNumber(params.reportingManagerId, 'reportingManagerId'),
        location_id: freshserviceNumber(params.locationId, 'locationId'),
        time_zone: params.timeZone,
        language: params.language,
        address: params.address,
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
