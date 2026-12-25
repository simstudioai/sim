import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

/** One document awaiting a keep-or-remove answer, as the digest lists it. */
export interface UnusedDocumentEmailRow {
  filename: string
  knowledgeBaseName: string
  /** Already formatted: when it is archived if nobody answers. */
  archiveOn: string
}

interface UnusedDocumentsEmailProps {
  workspaceName: string
  unusedDays: number
  /** Every document awaiting the recipient's answer, of which `documents` lists the first few. */
  total: number
  documents: UnusedDocumentEmailRow[]
  /** The workspace's unused document review page. */
  reviewLink: string
}

const SECONDARY_TEXT = { ...baseStyles.paragraph, margin: '0 0 12px' } as const

/**
 * The weekly digest of uploaded documents nobody has used for the workspace's review period.
 * Answering happens on the review page, signed in; the email carries no action links.
 */
export function UnusedDocumentsEmail({
  workspaceName,
  unusedDays,
  total,
  documents,
  reviewLink,
}: UnusedDocumentsEmailProps) {
  const noun = total === 1 ? 'document has' : 'documents have'
  return (
    <EmailLayout
      preview={`${total} ${noun} gone unused in ${workspaceName}`}
      showUnsubscribe={true}
    >
      <Text style={baseStyles.paragraph}>
        {formatCount(total)} uploaded {noun} not been used in {unusedDays} days in{' '}
        <EmailStrong>{workspaceName}</EmailStrong>. Keep the ones you still need. Each one without
        an answer is archived on the date shown, and can be restored from the review page.
      </Text>
      {documents.map((row) => (
        <Text key={`${row.knowledgeBaseName}-${row.filename}`} style={SECONDARY_TEXT}>
          <EmailStrong>{row.filename}</EmailStrong> · {row.knowledgeBaseName}
          <br />
          Archives on {row.archiveOn} without an answer
        </Text>
      ))}
      {total > documents.length ? (
        <Text style={baseStyles.paragraph}>
          {`And ${formatCount(total - documents.length)} more.`}
        </Text>
      ) : null}
      <EmailButton href={reviewLink}>Review documents</EmailButton>
    </EmailLayout>
  )
}
