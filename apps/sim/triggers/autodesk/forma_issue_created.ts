import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskIssueOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskFormaIssueCreatedTrigger: TriggerConfig = {
  id: 'autodesk_forma_issue_created',
  name: 'Autodesk Forma Issue Created',
  provider: 'autodesk',
  description: 'Trigger workflow when an issue is created in an ACC project',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_forma_issue_created',
    triggerOptions: autodeskFormaTriggerOptions,
    includeDropdown: true,
    setupInstructions: autodeskSetupInstructions('Issue Created'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_forma_issue_created'),
  }),

  outputs: buildAutodeskIssueOutputs(false),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
