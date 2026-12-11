import { BambooHRIcon } from '@/components/icons'
import {
  bamboohrSetupInstructions,
  bamboohrTriggerOptions,
  buildBambooHROutputs,
  buildBambooHRTriggerFields,
} from '@/triggers/bamboohr/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const bamboohrEmployeeCreatedTrigger: TriggerConfig = {
  id: 'bamboohr_employee_created',
  name: 'BambooHR Employee Created',
  provider: 'bamboohr',
  description: 'Trigger workflow when an employee record is created in BambooHR',
  version: '1.0.0',
  icon: BambooHRIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'bamboohr_employee_created',
    triggerOptions: bamboohrTriggerOptions,
    includeDropdown: true,
    setupInstructions: bamboohrSetupInstructions(
      'Employee Created',
      'Runs when the record is created, which can be before the start date. To act on the start date, use a schedule with Query Dataset. BambooHR also sends an update event for each new employee.'
    ),
    fieldsBeforeWebhookUrl: buildBambooHRTriggerFields('bamboohr_employee_created'),
  }),

  outputs: buildBambooHROutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
