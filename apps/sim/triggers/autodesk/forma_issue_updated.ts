import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskIssueOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskFormaIssueUpdatedTrigger: TriggerConfig = {
  id: 'autodesk_forma_issue_updated',
  name: 'Autodesk Forma Issue Updated',
  provider: 'autodesk',
  description: 'Trigger workflow when an issue is updated in an ACC project',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_forma_issue_updated',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Issue Updated'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_forma_issue_updated'),
  }),

  outputs: buildAutodeskIssueOutputs(true),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
