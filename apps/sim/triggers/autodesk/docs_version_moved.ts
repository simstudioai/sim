import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsVersionMovedTrigger: TriggerConfig = {
  id: 'autodesk_docs_version_moved',
  name: 'Autodesk Docs File Version Moved',
  provider: 'autodesk',
  description: 'Trigger workflow when a file version is moved into a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_version_moved',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('File Version Moved'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_version_moved'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_version_moved'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
