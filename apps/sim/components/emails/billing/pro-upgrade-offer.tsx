import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { PRO_TRIAL_DAYS } from '@/lib/billing/constants'

/** What Pro adds and its trial, shared by the two free-tier upgrade prompts. */
export function ProUpgradeOffer() {
  return (
    <>
      <Text style={baseStyles.paragraph}>
        Pro includes Sim-hosted models and tools with no API keys needed, 6,000 credits a month plus
        a 2,000-credit weekly refresh, 150 runs a minute, and 50 GB of storage.
      </Text>
      <Text style={baseStyles.paragraph}>
        Eligible new Pro subscribers start with a {PRO_TRIAL_DAYS}-day free trial.
      </Text>
    </>
  )
}
