import { toRecord } from '@sim/utils/object'
import { FRESHSALES_APPOINTMENT_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_APPOINTMENT_PARAMS, freshsalesAppointmentBody } from '@/tools/freshsales/params'
import type {
  FreshsalesAppointmentResponse,
  FreshsalesCreateAppointmentParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateAppointmentTool: ToolConfig<
  FreshsalesCreateAppointmentParams,
  FreshsalesAppointmentResponse
> = {
  id: 'freshsales_create_appointment',
  name: 'Freshsales Create Appointment',
  description:
    'Create an appointment, optionally on a contact, account or deal, and invite users and contacts.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...requireParams(FRESHSALES_APPOINTMENT_PARAMS, ['title', 'fromDate', 'endDate']),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/appointments'),
    method: 'POST',
    body: (params) => ({ appointment: freshsalesAppointmentBody(params) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        appointment: mapFreshworksFields(data.appointment, FRESHSALES_APPOINTMENT_PROPERTIES),
      },
    }
  },
  outputs: {
    appointment: {
      type: 'object',
      description: 'The new appointment',
      properties: FRESHSALES_APPOINTMENT_PROPERTIES,
    },
  },
}
