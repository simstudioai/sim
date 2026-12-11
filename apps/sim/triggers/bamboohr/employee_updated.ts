import { BambooHRIcon } from '@/components/icons'
import {
  bamboohrSetupInstructions,
  bamboohrTriggerOptions,
  buildBambooHROutputs,
  buildBambooHRTriggerFields,
} from '@/triggers/bamboohr/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const bamboohrEmployeeUpdatedTrigger: TriggerConfig = {
  id: 'bamboohr_employee_updated',
  name: 'BambooHR Employee Updated',
  provider: 'bamboohr',
  description: 'Trigger workflow when watched fields of an employee change in BambooHR',
  version: '1.0.0',
  icon: BambooHRIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'bamboohr_employee_updated',
    triggerOptions: bamboohrTriggerOptions,
    setupInstructions: bamboohrSetupInstructions(
      'Employee Updated',
      'A change dated in the future, such as a promotion or termination, runs the workflow when it takes effect. Fields in custom tables cannot be watched.'
    ),
    fieldsBeforeWebhookUrl: buildBambooHRTriggerFields('bamboohr_employee_updated'),
  }),

  outputs: buildBambooHROutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
