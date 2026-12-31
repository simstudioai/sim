import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsFolderDeletedTrigger: TriggerConfig = {
  id: 'autodesk_docs_folder_deleted',
  name: 'Autodesk Docs Folder Deleted',
  provider: 'autodesk',
  description: 'Trigger workflow when a folder is deleted in a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_folder_deleted',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Folder Deleted'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_folder_deleted'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_folder_deleted'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
