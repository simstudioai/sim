'use client'

import { ActivityRow, EmptyLine, type MenuIcon } from '@sim/emcn'
import { Check, Trash, Undo } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import type { ReviewDocumentData } from '@/lib/api/contracts/knowledge/document-review'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import DocumentReviewLoading from '@/app/workspace/[workspaceId]/knowledge/review/loading'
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
  const router = useRouter()
  const awaiting = useDocumentReview(workspaceId)
  const archived = useArchivedDocumentReview(workspaceId)

  if (awaiting.isPending || archived.isPending) return <DocumentReviewLoading />

  return (
    <Resource>
      <Resource.Header
        breadcrumbs={[
          {
            label: FOLDERED_RESOURCE_HEADERS.knowledge_base.rootLabel,
            onClick: () => router.push(`/workspace/${workspaceId}/knowledge`),
          },
          { label: 'Unused documents' },
        ]}
      />
      <Resource.Body width='page' className='gap-8'>
        <ReviewSection
          title='Awaiting review'
          emptyLabel='No documents awaiting review'
          errorFallback="Couldn't load documents awaiting review"
          dateLabel='Archives {date} if unanswered'
          workspaceId={workspaceId}
          query={awaiting}
          answers={['keep', 'remove']}
        />
        <ReviewSection
          title='Archived'
          emptyLabel='No archived documents'
          errorFallback="Couldn't load archived documents"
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
  errorFallback: string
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
  errorFallback,
  dateLabel,
  workspaceId,
  query,
  answers,
}: ReviewSectionProps) {
  const blocked = isBlockingQueryError(query)
  const data = readableData(query)
  const documents = data?.pages.flatMap((page) => page.documents) ?? []
  const loadFailed = query.error && (blocked || !query.isFetchNextPageError)
  return (
    <SettingsSection label={title}>
      {loadFailed && <QueryLoadError query={query} fallback={errorFallback} />}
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
    <ActivityRow
      readOnly
      flush
      title={document.filename}
      detail={when ? `${document.knowledgeBaseName} · ${when}` : document.knowledgeBaseName}
      actions={
        <SettingsRowActions
          subject={document.filename}
          actions={answers.map((kind) => ({
            id: kind,
            label:
              answer.isPending && answer.variables?.answer === kind
                ? ANSWER_LABELS[kind].pending
                : ANSWER_LABELS[kind].idle,
            icon: ANSWER_LABELS[kind].icon,
            primary: kind !== 'remove',
            destructive: kind === 'remove',
            disabled: answer.isPending,
            onSelect: () =>
              answer.mutate(
                {
                  workspaceId,
                  knowledgeBaseId: document.knowledgeBaseId,
                  answer: kind,
                  documentIds: [document.id],
                },
                { onError: (error) => toastError("Couldn't save answer", error) }
              ),
          }))}
        />
      }
    />
  )
}
