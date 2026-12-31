import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsFolderAddedTrigger: TriggerConfig = {
  id: 'autodesk_docs_folder_added',
  name: 'Autodesk Docs Folder Added',
  provider: 'autodesk',
  description: 'Trigger workflow when a folder is added in a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_folder_added',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Folder Added'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_folder_added'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_folder_added'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
