import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsFolderMovedTrigger: TriggerConfig = {
  id: 'autodesk_docs_folder_moved',
  name: 'Autodesk Docs Folder Moved',
  provider: 'autodesk',
  description: 'Trigger workflow when a folder is moved into a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_folder_moved',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Folder Moved'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_folder_moved'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_folder_moved'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
