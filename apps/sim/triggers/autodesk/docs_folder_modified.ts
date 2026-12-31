import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsFolderModifiedTrigger: TriggerConfig = {
  id: 'autodesk_docs_folder_modified',
  name: 'Autodesk Docs Folder Modified',
  provider: 'autodesk',
  description: 'Trigger workflow when a folder is modified in a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_folder_modified',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Folder Modified'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_folder_modified'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_folder_modified'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
