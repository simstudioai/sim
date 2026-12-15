import { AutodeskIcon } from '@/components/icons'
import {
  autodeskModelDerivativeTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskTranslationOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskModelDerivativeTranslationUpdatedTrigger: TriggerConfig = {
  id: 'autodesk_model_derivative_translation_updated',
  name: 'Autodesk Model Derivative Translation Progress',
  provider: 'autodesk',
  description: 'Trigger workflow when a Model Derivative translation job reports progress',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_model_derivative_translation_updated',
    triggerOptions: autodeskModelDerivativeTriggerOptions,
    setupInstructions: autodeskSetupInstructions('Translation Progress'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields(
      'autodesk_model_derivative_translation_updated'
    ),
  }),

  outputs: buildAutodeskTranslationOutputs('updated'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
