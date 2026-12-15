import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsVersionDeletedTrigger: TriggerConfig = {
  id: 'autodesk_docs_version_deleted',
  name: 'Autodesk Docs File Version Deleted',
  provider: 'autodesk',
  description: 'Trigger workflow when a file version is deleted in a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_version_deleted',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('File Version Deleted'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_version_deleted'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_version_deleted'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
