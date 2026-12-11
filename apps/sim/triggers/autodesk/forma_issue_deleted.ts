import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskIssueOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskFormaIssueDeletedTrigger: TriggerConfig = {
  id: 'autodesk_forma_issue_deleted',
  name: 'Autodesk Forma Issue Deleted',
  provider: 'autodesk',
  description: 'Trigger workflow when an issue is deleted in an ACC project',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_forma_issue_deleted',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Issue Deleted'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_forma_issue_deleted'),
  }),

  outputs: buildAutodeskIssueOutputs(false),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
