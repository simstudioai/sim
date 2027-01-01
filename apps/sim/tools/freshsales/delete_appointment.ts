import { recordIdParam } from '@/tools/freshsales/params'
import type {
  FreshsalesAppointmentIdParams,
  FreshsalesDeletedResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteAppointmentTool: ToolConfig<
  FreshsalesAppointmentIdParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_appointment',
  name: 'Freshsales Delete Appointment',
  description: 'Delete an appointment.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    appointmentId: recordIdParam('ID of the appointment to delete'),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/appointments/${freshsalesId(params.appointmentId, 'appointmentId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.appointmentId, 'appointmentId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the appointment' },
    id: { type: 'string', description: 'ID of the deleted appointment' },
  },
}
