import { Section, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'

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
    <EmailLayout preview={`${workflowName} uses a retired model`} showUnsubscribe={true}>
      <Text style={baseStyles.greeting}>{recipientName ? `Hi ${recipientName},` : 'Hi,'}</Text>

      <Text style={baseStyles.paragraph}>
        Your workflow {workflowName} uses {model}, which its provider has retired. Blocks that call
        it will fail until you pick a different model.
      </Text>

      <Section style={baseStyles.infoBox}>
        <Text style={baseStyles.infoBoxTitle}>What to do</Text>
        <Text style={baseStyles.infoBoxList}>
          Open the workflow, select a current model in each block that uses {model}, and deploy
          again if the workflow is deployed.
        </Text>
      </Section>

      {workflowLink ? <EmailButton href={workflowLink}>Open workflow</EmailButton> : null}

      <div style={baseStyles.divider} />

      <Text style={baseStyles.footnote}>
        Sent to the workflow's owner and workspace admins, at most once a month for each retired
        model the workflow uses.
      </Text>
    </EmailLayout>
  )
}

export default DeprecatedModelEmail
