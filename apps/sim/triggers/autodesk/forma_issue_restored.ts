import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskIssueOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskFormaIssueRestoredTrigger: TriggerConfig = {
  id: 'autodesk_forma_issue_restored',
  name: 'Autodesk Forma Issue Restored',
  provider: 'autodesk',
  description: 'Trigger workflow when a deleted issue is restored in an ACC project',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_forma_issue_restored',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Issue Restored'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_forma_issue_restored'),
  }),

  outputs: buildAutodeskIssueOutputs(false),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
