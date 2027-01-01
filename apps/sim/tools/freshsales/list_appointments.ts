import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_APPOINTMENT_PROPERTIES } from '@/tools/freshsales/outputs'
import type {
  FreshsalesAppointmentsPageResponse,
  FreshsalesListAppointmentsParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_PAGE_PARAM,
  FRESHSALES_READ,
  freshsalesNextPage,
  freshsalesPage,
  freshsalesTotal,
  freshsalesUrl,
  TOTAL_OUTPUT,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesListAppointmentsTool: ToolConfig<
  FreshsalesListAppointmentsParams,
  FreshsalesAppointmentsPageResponse
> = {
  id: 'freshsales_list_appointments',
  name: 'Freshsales List Appointments',
  description:
    'List appointments that match one filter: open for upcoming ones or complete for past ones.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'open for upcoming appointments (default) or complete for past ones',
    },
    ...FRESHSALES_PAGE_PARAM,
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(params.domain, '/appointments', {
        filter: params.filter?.trim() || 'open',
        page: freshsalesPage(params.page),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        appointments: toArray(data.appointments).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_APPOINTMENT_PROPERTIES)
        ),
        total: freshsalesTotal(data.meta),
        nextPage: freshsalesNextPage(data.meta, params?.page),
      },
    }
  },
  outputs: {
    appointments: {
      type: 'array',
      description: 'Appointments on this page',
      items: { type: 'object', properties: FRESHSALES_APPOINTMENT_PROPERTIES },
    },
    total: TOTAL_OUTPUT,
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
