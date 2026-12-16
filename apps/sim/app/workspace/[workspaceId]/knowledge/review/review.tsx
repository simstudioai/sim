'use client'

import { Chip } from '@sim/emcn'
import { Database } from '@sim/emcn/icons'
import { format } from 'date-fns'
import type { ReviewDocumentData } from '@/lib/api/contracts/knowledge/document-review'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import DocumentReviewLoading from '@/app/workspace/[workspaceId]/knowledge/review/loading'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import {
  type DocumentReviewAnswer,
  useAnswerDocumentReview,
  useDocumentReview,
} from '@/hooks/queries/kb/document-review'

interface DocumentReviewProps {
  workspaceId: string
}

/**
 * Uploaded documents nobody has used, awaiting a keep-or-remove answer, and the ones the review
 * archived. Each person sees what they uploaded; a workspace admin sees every document.
 */
export function DocumentReview({ workspaceId }: DocumentReviewProps) {
  const query = useDocumentReview(workspaceId)

  if (query.isPending) return <DocumentReviewLoading />

  return (
    <Resource>
      <Resource.Header icon={Database} title='Unused documents' />
      <div className='min-h-0 flex-1 overflow-y-auto py-6'>
        <div className='mx-auto flex max-w-[960px] flex-col gap-8 px-8'>
          {query.error ? (
            <div role='alert' className='flex flex-col items-center gap-3 p-6'>
              <p className='text-[var(--text-error)] text-small'>{query.error.message}</p>
              <Chip onClick={() => query.refetch()}>Retry</Chip>
            </div>
          ) : (
            <>
              <ReviewSection
                title='Awaiting review'
                emptyLabel='Nothing is awaiting review'
                workspaceId={workspaceId}
                documents={query.data.awaiting}
                answers={['keep', 'remove']}
              />
              <ReviewSection
                title='Archived'
                emptyLabel='No archived documents'
                workspaceId={workspaceId}
                documents={query.data.archived}
                answers={['restore']}
              />
            </>
          )}
        </div>
      </div>
    </Resource>
  )
}

const ANSWER_LABELS: Record<DocumentReviewAnswer, { idle: string; pending: string }> = {
  keep: { idle: 'Keep', pending: 'Keeping...' },
  remove: { idle: 'Remove', pending: 'Removing...' },
  restore: { idle: 'Restore', pending: 'Restoring...' },
}

interface ReviewSectionProps {
  title: string
  emptyLabel: string
  workspaceId: string
  documents: ReviewDocumentData[]
  answers: DocumentReviewAnswer[]
}

function ReviewSection({ title, emptyLabel, workspaceId, documents, answers }: ReviewSectionProps) {
  return (
    <section className='flex flex-col gap-2'>
      <h2 className='px-2 text-[var(--text-muted)] text-small'>{title}</h2>
      {documents.length === 0 ? (
        <p className='px-2 text-[var(--text-muted)] text-small'>{emptyLabel}</p>
      ) : (
        <div className='divide-y divide-[var(--border)] px-2'>
          {documents.map((doc) => (
            <ReviewRow key={doc.id} workspaceId={workspaceId} document={doc} answers={answers} />
          ))}
        </div>
      )}
    </section>
  )
}

interface ReviewRowProps {
  workspaceId: string
  document: ReviewDocumentData
  answers: DocumentReviewAnswer[]
}

function ReviewRow({ workspaceId, document, answers }: ReviewRowProps) {
  const answer = useAnswerDocumentReview()
  const when = document.archivesAt
    ? `Archived on ${format(new Date(document.archivesAt), 'MMM d, yyyy')} without an answer`
    : document.archivedAt
      ? `Archived ${format(new Date(document.archivedAt), 'MMM d, yyyy')}`
      : null

  return (
    <div className='flex min-w-0 flex-col gap-2 py-2 first:pt-0 last:pb-0'>
      <SettingsResourceRow
        title={document.filename}
        description={when ? `${document.knowledgeBaseName} · ${when}` : document.knowledgeBaseName}
        trailing={
          <div className='flex items-center gap-2'>
            {answers.map((kind) => (
              <Chip
                key={kind}
                disabled={answer.isPending}
                onClick={() =>
                  answer.mutate({ workspaceId, answer: kind, documentIds: [document.id] })
                }
              >
                {answer.isPending && answer.variables?.answer === kind
                  ? ANSWER_LABELS[kind].pending
                  : ANSWER_LABELS[kind].idle}
              </Chip>
            ))}
          </div>
        }
      />
      {answer.error && (
        <p role='alert' className='text-[var(--text-error)] text-caption'>
          {answer.error.message}
        </p>
      )}
    </div>
  )
}
