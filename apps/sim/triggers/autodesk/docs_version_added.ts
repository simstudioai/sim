import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsVersionAddedTrigger: TriggerConfig = {
  id: 'autodesk_docs_version_added',
  name: 'Autodesk Docs File Version Added',
  provider: 'autodesk',
  description: 'Trigger workflow when a file version is added in a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_version_added',
    triggerOptions: autodeskFormaTriggerOptions,
    includeDropdown: true,
    setupInstructions: autodeskSetupInstructions('File Version Added'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_version_added'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_version_added'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
