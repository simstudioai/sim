'use client'

import { ActivityRow, EmptyLine, type MenuIcon } from '@sim/emcn'
import { Check, Database, Trash, Undo } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { ReviewDocumentData } from '@/lib/api/contracts/knowledge/document-review'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import DocumentReviewLoading from '@/app/workspace/[workspaceId]/knowledge/review/loading'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  type DocumentReviewAnswer,
  useAnswerDocumentReview,
  useArchivedDocumentReview,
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
  const awaiting = useDocumentReview(workspaceId)
  const archived = useArchivedDocumentReview(workspaceId)

  if (awaiting.isPending || archived.isPending) return <DocumentReviewLoading />

  return (
    <Resource>
      <Resource.Header icon={Database} title='Unused documents' />
      <Resource.Body width='page' className='gap-8'>
        <ReviewSection
          title='Awaiting review'
          emptyLabel='No documents awaiting review'
          dateLabel='Archives {date} without an answer'
          workspaceId={workspaceId}
          query={awaiting}
          answers={['keep', 'remove']}
        />
        <ReviewSection
          title='Archived'
          emptyLabel='No archived documents'
          dateLabel='Archived {date}'
          workspaceId={workspaceId}
          query={archived}
          answers={['restore']}
        />
      </Resource.Body>
    </Resource>
  )
}

const ANSWER_LABELS: Record<
  DocumentReviewAnswer,
  { idle: string; pending: string; icon: MenuIcon }
> = {
  keep: { idle: 'Keep', pending: 'Keeping…', icon: Check },
  remove: { idle: 'Remove', pending: 'Removing…', icon: Trash },
  restore: { idle: 'Restore', pending: 'Restoring…', icon: Undo },
}

interface ReviewSectionProps {
  title: string
  emptyLabel: string
  /** How a row's date reads, `{date}` standing for it. */
  dateLabel: string
  workspaceId: string
  query: ReturnType<typeof useDocumentReview>
  answers: DocumentReviewAnswer[]
}

/**
 * One paged review list. A failed load shows above any rows still cached from an earlier one, and
 * a failed next page shows where the next page would load.
 */
function ReviewSection({
  title,
  emptyLabel,
  dateLabel,
  workspaceId,
  query,
  answers,
}: ReviewSectionProps) {
  const blocked = isBlockingQueryError(query)
  const data = blocked ? undefined : query.data
  const documents = data?.pages.flatMap((page) => page.documents) ?? []
  const loadFailed = query.error && (blocked || !query.isFetchNextPageError)
  return (
    <SettingsSection label={title}>
      {loadFailed && (
        <SettingsQueryErrorState
          error={query.error}
          fallback={`Couldn't load ${title.toLowerCase()}`}
          isRetrying={query.isFetching}
          onRetry={() => query.refetch()}
        />
      )}
      {documents.length === 0 ? (
        !loadFailed && <EmptyLine>{emptyLabel}</EmptyLine>
      ) : (
        <div className='flex flex-col gap-0.5'>
          {documents.map((doc) => (
            <ReviewRow
              key={doc.id}
              workspaceId={workspaceId}
              document={doc}
              dateLabel={dateLabel}
              answers={answers}
            />
          ))}
        </div>
      )}
      <SettingsListPagination
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        isFetchNextPageError={query.isFetchNextPageError}
        error={query.error}
        fetchNextPage={query.fetchNextPage}
        fallback="Couldn't load more documents"
      />
    </SettingsSection>
  )
}

interface ReviewRowProps {
  workspaceId: string
  document: ReviewDocumentData
  dateLabel: string
  answers: DocumentReviewAnswer[]
}

function ReviewRow({ workspaceId, document, dateLabel, answers }: ReviewRowProps) {
  const answer = useAnswerDocumentReview()
  const when = document.date && dateLabel.replace('{date}', formatDate(new Date(document.date)))

  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <ActivityRow
        readOnly
        flush
        title={document.filename}
        detail={when ? `${document.knowledgeBaseName} · ${when}` : document.knowledgeBaseName}
        actions={
          <SettingsRowActions
            subject={document.filename}
            actions={answers.map((kind) => ({
              label:
                answer.isPending && answer.variables?.answer === kind
                  ? ANSWER_LABELS[kind].pending
                  : ANSWER_LABELS[kind].idle,
              icon: ANSWER_LABELS[kind].icon,
              primary: kind !== 'remove',
              destructive: kind === 'remove',
              disabled: answer.isPending,
              onSelect: () =>
                answer.mutate({
                  workspaceId,
                  knowledgeBaseId: document.knowledgeBaseId,
                  answer: kind,
                  documentIds: [document.id],
                }),
            }))}
          />
        }
      />
      {answer.error && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {getUserFacingErrorMessage(answer.error, "Couldn't save your answer. Try again.")}
        </p>
      )}
    </div>
  )
}
