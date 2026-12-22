import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface DeprecatedModelEmailProps {
  recipientName?: string
  workflowName: string
  model: string
  /** The model those blocks now run on. Absent when the retired model names none. */
  successor?: string
  /** Deep link to the workflow. Absent when the workspace is unknown. */
  workflowLink?: string
}

/**
 * Sent when a workflow runs a model its provider has retired: it says which model
 * the blocks now run on, or, when there is no successor, that they fail until the
 * owner picks another model.
 */
export function DeprecatedModelEmail({
  recipientName,
  workflowName,
  model,
  successor,
  workflowLink,
}: DeprecatedModelEmailProps) {
  return (
    <EmailLayout
      preview={`${workflowName} uses a retired model`}
      recipientName={recipientName}
      showUnsubscribe={true}
    >
      {successor ? (
        <>
          <Text style={baseStyles.paragraph}>
            The workflow <EmailStrong>{workflowName}</EmailStrong> uses {model}, which its provider
            has retired. Blocks that use it now run on {successor} instead, and are billed at its
            price.
          </Text>
          <Text style={baseStyles.paragraph}>
            To choose a different model, open the workflow, select it in each block that uses{' '}
            {model}, and deploy again if the workflow is deployed.
          </Text>
        </>
      ) : (
        <>
          <Text style={baseStyles.paragraph}>
            The workflow <EmailStrong>{workflowName}</EmailStrong> uses {model}, which its provider
            has retired. Blocks that call it will fail until you pick a different model.
          </Text>
          <Text style={baseStyles.paragraph}>
            Open the workflow, select a current model in each block that uses {model}, and deploy
            again if the workflow is deployed.
          </Text>
        </>
      )}
      {workflowLink ? <EmailButton href={workflowLink}>Open workflow</EmailButton> : null}
    </EmailLayout>
  )
}

export default DeprecatedModelEmail
