import { Link, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'
import type { TrialRefusal } from '@/lib/billing/trial'
import { getBaseUrl } from '@/lib/core/utils/urls'

interface PlanWelcomeEmailProps {
  planName: string
  userName?: string
  loginLink?: string
  trial?: {
    /** When the trial ends and the card is first charged, already formatted for display. */
    endsOn: string
    /** Credits the trial includes, already formatted for display. */
    credits: string
  }
  /** Why the checkout's free trial was refused, so the plan is paid from the start. */
  trialRefusal?: TrialRefusal
}

const TRIAL_REFUSAL_REASONS: Record<TrialRefusal, string> = {
  'card-prepaid': "Prepaid cards can't start a free trial",
  'card-unidentified': "Your card couldn't be checked for a free trial",
  'card-already-trialed': 'Your card has already started a free trial',
  'account-already-trialed': 'Your account has already started a free trial',
}

export function PlanWelcomeEmail({
  planName,
  userName,
  loginLink,
  trial,
  trialRefusal,
}: PlanWelcomeEmailProps) {
  const baseUrl = getBaseUrl()
  const cta = loginLink || `${baseUrl}/login`

  const previewText = trial
    ? `Sim: Your ${planName} free trial has started`
    : `Sim: Your ${planName} plan is active`

  return (
    <EmailLayout preview={previewText} recipientName={userName} showUnsubscribe={true}>
      {trial ? (
        <Text style={baseStyles.paragraph}>
          Your {planName} free trial has started. It includes {trial.credits} credits and runs until{' '}
          <EmailStrong>{trial.endsOn}</EmailStrong>. Your card is charged for {planName} when the
          trial ends unless you cancel before then in Settings → Subscription.
        </Text>
      ) : (
        <Text style={baseStyles.paragraph}>
          Your {planName} plan is active.{' '}
          {trialRefusal &&
            `${TRIAL_REFUSAL_REASONS[trialRefusal]}, so your card is charged for ${planName} now instead. `}
          You can manage it in Settings → Subscription.
        </Text>
      )}
      <EmailButton href={cta}>Open Sim</EmailButton>
      <Text style={baseStyles.paragraph}>
        Want help getting started?{' '}
        <Link href={`${baseUrl}/team`} style={baseStyles.link}>
          Schedule a call
        </Link>{' '}
        with our team.
      </Text>
    </EmailLayout>
  )
}

export default PlanWelcomeEmail
