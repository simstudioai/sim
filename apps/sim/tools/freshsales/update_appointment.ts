import { toRecord } from '@sim/utils/object'
import { FRESHSALES_APPOINTMENT_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_APPOINTMENT_PARAMS,
  freshsalesAppointmentBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type {
  FreshsalesAppointmentResponse,
  FreshsalesUpdateAppointmentParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateAppointmentTool: ToolConfig<
  FreshsalesUpdateAppointmentParams,
  FreshsalesAppointmentResponse
> = {
  id: 'freshsales_update_appointment',
  name: 'Freshsales Update Appointment',
  description: 'Update an appointment. Only the fields given change.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    appointmentId: recordIdParam('ID of the appointment to update'),
    ...FRESHSALES_APPOINTMENT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/appointments/${freshsalesId(params.appointmentId, 'appointmentId')}`
      ),
    method: 'PUT',
    body: (params) => ({ appointment: requireChanges(freshsalesAppointmentBody(params)) }),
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
      description: 'The updated appointment',
      properties: FRESHSALES_APPOINTMENT_PROPERTIES,
    },
  },
}
