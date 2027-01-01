import { toRecord } from '@sim/utils/object'
import { FRESHSALES_APPOINTMENT_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type {
  FreshsalesAppointmentIdParams,
  FreshsalesAppointmentResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesGetAppointmentTool: ToolConfig<
  FreshsalesAppointmentIdParams,
  FreshsalesAppointmentResponse
> = {
  id: 'freshsales_get_appointment',
  name: 'Freshsales Get Appointment',
  description: 'Get an appointment by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    appointmentId: recordIdParam('Appointment ID'),
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/appointments/${freshsalesId(params.appointmentId, 'appointmentId')}`
      ),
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
      description: 'The appointment',
      properties: FRESHSALES_APPOINTMENT_PROPERTIES,
    },
  },
}
