import { AutodeskIcon } from '@/components/icons'
import {
  autodeskFormaTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskDataManagementOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskDocsVersionCopiedTrigger: TriggerConfig = {
  id: 'autodesk_docs_version_copied',
  name: 'Autodesk Docs File Version Copied',
  provider: 'autodesk',
  description: 'Trigger workflow when a file version is copied into a watched Autodesk Docs folder',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_docs_version_copied',
    triggerOptions: autodeskFormaTriggerOptions,
    setupInstructions: autodeskSetupInstructions('File Version Copied'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields('autodesk_docs_version_copied'),
  }),

  outputs: buildAutodeskDataManagementOutputs('autodesk_docs_version_copied'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
