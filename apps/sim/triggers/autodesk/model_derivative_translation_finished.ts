import { AutodeskIcon } from '@/components/icons'
import {
  autodeskModelDerivativeTriggerOptions,
  autodeskSetupInstructions,
  buildAutodeskTranslationFinishedOutputs,
  buildAutodeskTriggerFields,
} from '@/triggers/autodesk/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const autodeskModelDerivativeTranslationFinishedTrigger: TriggerConfig = {
  id: 'autodesk_model_derivative_translation_finished',
  name: 'Autodesk Model Derivative Translation Finished',
  provider: 'autodesk',
  description:
    'Trigger workflow when a Model Derivative translation job finishes, whether it succeeded or failed',
  version: '1.0.0',
  icon: AutodeskIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'autodesk_model_derivative_translation_finished',
    triggerOptions: autodeskModelDerivativeTriggerOptions,
    includeDropdown: true,
    setupInstructions: autodeskSetupInstructions('Translation Finished'),
    fieldsBeforeWebhookUrl: buildAutodeskTriggerFields(
      'autodesk_model_derivative_translation_finished'
    ),
  }),

  outputs: buildAutodeskTranslationFinishedOutputs(),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
