import { Body, Head, Html, Preview, Text } from '@react-email/components'
import { plainEmailStyles as styles } from '@/components/emails/_styles'

interface OnboardingFollowupEmailProps {
  userName?: string
}

export function OnboardingFollowupEmail({ userName }: OnboardingFollowupEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Quick question</Preview>
      <Body style={styles.body}>
        <div style={styles.container}>
          <Text style={styles.p}>{userName ? `Hey ${userName},` : 'Hey,'}</Text>
          <Text style={styles.p}>
            It&apos;s been a few days since you signed up. I hope you&apos;re enjoying Sim.
          </Text>
          <Text style={styles.p}>
            What did you expect when you signed up, and what did you get?
          </Text>
          <Text style={styles.p}>Reply and let me know. It helps us improve Sim.</Text>
          <Text style={styles.p}>
            Thanks,
            <br />
            Emir
            <br />
            Founder, Sim
          </Text>
        </div>
      </Body>
    </Html>
  )
}

export default OnboardingFollowupEmail
