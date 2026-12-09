import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface DeprecatedModelEmailProps {
  recipientName?: string
  workflowName: string
  model: string
  /** Deep link to the workflow. Absent when the workspace is unknown. */
  workflowLink?: string
}

/**
 * Sent when a workflow runs a model its provider has retired, so the owner can
 * switch it before more runs fail.
 */
export function DeprecatedModelEmail({
  recipientName,
  workflowName,
  model,
  workflowLink,
}: DeprecatedModelEmailProps) {
  return (
    <EmailLayout
      preview={`${workflowName} uses a retired model`}
      recipientName={recipientName}
      showUnsubscribe={true}
    >
      <Text style={baseStyles.paragraph}>
        The workflow <EmailStrong>{workflowName}</EmailStrong> uses {model}, which its provider has
        retired. Blocks that call it will fail until you pick a different model.
      </Text>
      <Text style={baseStyles.paragraph}>
        Open the workflow, select a current model in each block that uses {model}, and deploy again
        if the workflow is deployed.
      </Text>
      {workflowLink ? <EmailButton href={workflowLink}>Open workflow</EmailButton> : null}
    </EmailLayout>
  )
}

export default DeprecatedModelEmail
