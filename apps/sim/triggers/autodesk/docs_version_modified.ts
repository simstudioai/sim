import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsVersionModifiedTrigger: TriggerConfig = {
  id: 'autodesk_docs_version_modified',
  name: 'Autodesk Docs File Version Modified',
  provider: 'autodesk',
  description: 'Trigger workflow when a file version changes in a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_version_modified',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('File Version Modified'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_version_modified'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_version_modified'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
