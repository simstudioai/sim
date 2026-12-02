import { Section, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'

/**
 * Why the recipient is hearing about this file: they were `@`-mentioned in a comment, someone
 * replied in a thread they are part of, or they were `@`-mentioned in the document itself.
 */
export type FileCommentEmailKind = 'comment-mention' | 'reply' | 'document-mention'

interface FileCommentEmailProps {
  kind: FileCommentEmailKind
  recipientName?: string
  actorName: string
  fileName: string
  /** The passage the thread is attached to, or the text around a document mention. */
  quote?: string
  /** The comment, as the reader sees it. Absent for a document mention. */
  commentText?: string
  link: string
}

const HEADLINE: Record<FileCommentEmailKind, (actor: string, file: string) => string> = {
  'comment-mention': (actor, file) => `${actor} mentioned you in a comment on ${file}.`,
  reply: (actor, file) => `${actor} replied to a comment thread you're in on ${file}.`,
  'document-mention': (actor, file) => `${actor} mentioned you in ${file}.`,
}

/** The subject line for a {@link FileCommentEmail}. */
export function fileCommentEmailSubject(
  kind: FileCommentEmailKind,
  actorName: string,
  fileName: string
): string {
  if (kind === 'reply') return `${actorName} replied on ${fileName}`
  return `${actorName} mentioned you in ${fileName}`
}

/** Tells a workspace member about a comment or mention that concerns them in a file. */
export function FileCommentEmail({
  kind,
  recipientName,
  actorName,
  fileName,
  quote,
  commentText,
  link,
}: FileCommentEmailProps) {
  const headline = HEADLINE[kind](actorName, fileName)

  return (
    <EmailLayout preview={headline} showUnsubscribe={true}>
      <Text style={baseStyles.greeting}>{recipientName ? `Hi ${recipientName},` : 'Hi,'}</Text>

      <Text style={baseStyles.paragraph}>{headline}</Text>

      {quote ? (
        <Section style={baseStyles.infoBox}>
          <Text style={baseStyles.infoBoxTitle}>
            {kind === 'document-mention' ? 'In the document' : 'On the passage'}
          </Text>
          <Text style={baseStyles.infoBoxList}>{quote}</Text>
        </Section>
      ) : null}

      {commentText ? (
        <Text style={{ ...baseStyles.paragraph, whiteSpace: 'pre-wrap' }}>{commentText}</Text>
      ) : null}

      <EmailButton href={link}>
        {kind === 'document-mention' ? 'Open file' : 'Open comment'}
      </EmailButton>

      <div style={baseStyles.divider} />

      <Text style={baseStyles.footnote}>
        Sent because you're a member of the workspace this file belongs to.
      </Text>
    </EmailLayout>
  )
}

export default FileCommentEmail
