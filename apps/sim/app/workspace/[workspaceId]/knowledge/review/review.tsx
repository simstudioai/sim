'use client'

import { Chip } from '@sim/emcn'
import { Database } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import type { ReviewDocumentData } from '@/lib/api/contracts/knowledge/document-review'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import DocumentReviewLoading from '@/app/workspace/[workspaceId]/knowledge/review/loading'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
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
      <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable_both-edges] md:px-page-inline'>
        <div className='mx-auto flex w-full max-w-page flex-col gap-8 pb-page-block'>
          <ReviewSection
            title='Awaiting review'
            emptyLabel='Nothing is awaiting review'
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
  const documents = query.data?.pages.flatMap((page) => page.documents) ?? []
  const loadFailed = query.error && !query.isFetchNextPageError
  return (
    <SettingsSection label={title}>
      {loadFailed && (
        <SettingsQueryErrorState
          variant='inline'
          error={query.error}
          fallback={`Could not load ${title.toLowerCase()}`}
          isRetrying={query.isFetching}
          onRetry={() => query.refetch()}
        />
      )}
      {documents.length === 0 ? (
        !loadFailed && <SettingsEmptyState variant='inline'>{emptyLabel}</SettingsEmptyState>
      ) : (
        <div className={RESOURCE_LIST_STACK}>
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
        fallback='Could not load more documents'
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
      <SettingsResourceRow
        title={document.filename}
        description={when ? `${document.knowledgeBaseName} · ${when}` : document.knowledgeBaseName}
        trailing={
          <div className='flex items-center gap-2'>
            {answers.map((kind) => (
              <Chip
                key={kind}
                variant={kind === 'restore' ? 'primary' : undefined}
                disabled={answer.isPending}
                onClick={() =>
                  answer.mutate({
                    workspaceId,
                    knowledgeBaseId: document.knowledgeBaseId,
                    answer: kind,
                    documentIds: [document.id],
                  })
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
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {answer.error.message}
        </p>
      )}
    </div>
  )
}
