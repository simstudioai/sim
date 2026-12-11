import { BambooHRIcon } from '@/components/icons'
import {
  bamboohrSetupInstructions,
  bamboohrTriggerOptions,
  buildBambooHROutputs,
  buildBambooHRTriggerFields,
} from '@/triggers/bamboohr/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const bamboohrEmployeeDeletedTrigger: TriggerConfig = {
  id: 'bamboohr_employee_deleted',
  name: 'BambooHR Employee Deleted',
  provider: 'bamboohr',
  description: 'Trigger workflow when an employee record is deleted in BambooHR',
  version: '1.0.0',
  icon: BambooHRIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'bamboohr_employee_deleted',
    triggerOptions: bamboohrTriggerOptions,
    setupInstructions: bamboohrSetupInstructions(
      'Employee Deleted',
      'Runs when a record is deleted. Someone leaving is usually a status change instead, so use Employee Updated and watch their status.'
    ),
    fieldsBeforeWebhookUrl: buildBambooHRTriggerFields('bamboohr_employee_deleted'),
  }),

  outputs: buildBambooHROutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
