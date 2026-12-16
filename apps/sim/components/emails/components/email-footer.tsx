import { Link, Section, Text } from '@react-email/components'
import { SIM_DOCS_URL, SIM_SITE_URL, SIM_SUPPORT_EMAIL } from '@sim/utils/site'
import { baseStyles } from '@/components/emails/_styles'
import { isHosted } from '@/lib/core/config/env-flags'
import { getBaseUrl } from '@/lib/core/utils/urls'

const FOOTER_LINKS = [
  { label: 'Sim', href: SIM_SITE_URL },
  { label: 'Docs', href: SIM_DOCS_URL },
  { label: 'Privacy', href: `${SIM_SITE_URL}/privacy` },
  { label: 'Terms', href: `${SIM_SITE_URL}/terms` },
] as const

interface EmailFooterProps {
  baseUrl?: string
  /**
   * Whether to show unsubscribe link. Defaults to true.
   * Set to false for transactional emails where unsubscribe doesn't apply.
   */
  showUnsubscribe?: boolean
}

/**
 * The closing links and address, under a hairline at the end of the column.
 *
 * For non-transactional emails, the unsubscribe link uses placeholders
 * {{UNSUBSCRIBE_TOKEN}} and {{UNSUBSCRIBE_EMAIL}} which are replaced
 * by the mailer when sending.
 */
export function EmailFooter({ baseUrl = getBaseUrl(), showUnsubscribe = true }: EmailFooterProps) {
  return (
    <Section style={baseStyles.footer}>
      <Text style={baseStyles.footerText}>
        {FOOTER_LINKS.map(({ label, href }) => (
          <span key={label}>
            <Link href={href} style={baseStyles.footerLink} rel='noopener noreferrer'>
              {label}
            </Link>
            {' · '}
          </span>
        ))}
        {/*
          A raw anchor, not `<Link>`: react-email's Link hardcodes
          target="_blank", which on a mailto: opens a blank tab beside
          the compose window in most webmail clients.
        */}
        <a href={`mailto:${SIM_SUPPORT_EMAIL}`} style={baseStyles.footerLink}>
          {SIM_SUPPORT_EMAIL}
        </a>
        {showUnsubscribe && (
          <>
            {' · '}
            <Link
              href={`${baseUrl}/unsubscribe?token={{UNSUBSCRIBE_TOKEN}}&email={{UNSUBSCRIBE_EMAIL}}`}
              style={baseStyles.footerLink}
              rel='noopener noreferrer'
            >
              Unsubscribe
            </Link>
          </>
        )}
        <br />© {new Date().getFullYear()} Sim
        {isHosted && ', 80 Langton St, San Francisco, CA 94103, USA'}
      </Text>
    </Section>
  )
}

export default EmailFooter
