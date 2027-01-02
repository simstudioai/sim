import { Body, Head, Html, Preview, Text } from '@react-email/components'
import { plainEmailStyles as styles } from '@/components/emails/_styles'

interface AbandonedCheckoutEmailProps {
  userName?: string
}

export function AbandonedCheckoutEmail({ userName }: AbandonedCheckoutEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Did you run into an issue with your upgrade?</Preview>
      <Body style={styles.body}>
        <div style={styles.container}>
          <Text style={styles.p}>{userName ? `Hi ${userName},` : 'Hi,'}</Text>
          <Text style={styles.p}>
            I saw you started upgrading your Sim plan but didn&apos;t finish.
          </Text>
          <Text style={styles.p}>
            Did you run into a problem or have a question? I&apos;m happy to help.
          </Text>
          <Text style={styles.p}>
            — Emir
            <br />
            Founder, Sim
          </Text>
        </div>
      </Body>
    </Html>
  )
}

export default AbandonedCheckoutEmail
