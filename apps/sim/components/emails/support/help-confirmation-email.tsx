import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailLayout } from '@/components/emails/components'

interface HelpConfirmationEmailProps {
  type?: 'bug' | 'feedback' | 'feature_request' | 'other'
  attachmentCount?: number
}

const TYPE_LABEL = {
  bug: 'bug report',
  feedback: 'feedback',
  feature_request: 'feature request',
  other: 'message',
} as const

export function HelpConfirmationEmail({
  type = 'other',
  attachmentCount = 0,
}: HelpConfirmationEmailProps) {
  const typeLabel = TYPE_LABEL[type]

  return (
    <EmailLayout preview={`We received your ${typeLabel}`} showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>
        We received your {typeLabel}
        {attachmentCount > 0 && ` and ${attachmentCount} image${attachmentCount > 1 ? 's' : ''}`}.
        We&apos;ll get back to you shortly.
      </Text>
    </EmailLayout>
  )
}

export default HelpConfirmationEmail
