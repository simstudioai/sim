import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ACTIVITIES_OUTPUT,
  type GoogleWorkspaceAdminListActivitiesParams,
  type GoogleWorkspaceAdminListActivitiesResponse,
  NEXT_PAGE_TOKEN_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapActivity,
  REPORTS_API_BASE,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listActivitiesTool: ToolConfig<
  GoogleWorkspaceAdminListActivitiesParams,
  GoogleWorkspaceAdminListActivitiesResponse
> = {
  id: 'google_workspace_admin_list_activities',
  name: 'Google Workspace List Audit Activities',
  description:
    'List audit log activity from the Reports API, such as sign-ins, Admin console changes, or Drive events, for one user or the whole account',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.reportsAudit],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    applicationName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Application whose events to list, such as login, admin, drive, token, user_accounts, groups, gmail, calendar, mobile, or saml',
    },
    userKey: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Primary email or profile ID of the user who performed the activity (the actor). Leave blank for every user. To find admin events about a user, such as SUSPEND_USER, leave this blank and filter with USER_EMAIL==jane@example.com',
    },
    startTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Start of the time range in RFC 3339 format, such as 2026-08-01T00:00:00.000Z. Required with endTime for gmail, at most 30 days apart',
    },
    endTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'End of the time range in RFC 3339 format. Defaults to the time of the request. Required with startTime for gmail',
    },
    eventName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only events with this name, such as login_failure or CHANGE_PASSWORD',
    },
    filters: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated event parameter filters with relational operators, such as doc_id==12345. For admin events about a user (such as SUSPEND_USER or DELETE_USER), set eventName and use USER_EMAIL==jane@example.com',
    },
    actorIpAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only activity from this IPv4 or IPv6 address',
    },
    customerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Customer ID of the account. Leave blank for your own account',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Records per page, 1 to 1000. Defaults to 1000',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Token from a previous call, to read the next page',
    },
  },

  request: {
    url: (params) => {
      const userKey = params.userKey?.trim() || 'all'
      const url = new URL(
        `${REPORTS_API_BASE}/activity/users/${safeUrlPathSegment(userKey, 'userKey')}/applications/${safeUrlPathSegment(params.applicationName, 'applicationName')}`
      )
      setQueryParams(url, {
        startTime: params.startTime?.trim(),
        endTime: params.endTime?.trim(),
        eventName: params.eventName?.trim(),
        filters: params.filters?.trim(),
        actorIpAddress: params.actorIpAddress?.trim(),
        customerId: params.customerId?.trim(),
        maxResults: params.maxResults,
        pageToken: params.pageToken?.trim(),
      })
      return url.toString()
    },
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return {
      success: true,
      output: {
        activities: toArray(data.items).map(mapActivity),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    activities: ACTIVITIES_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
