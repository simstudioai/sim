import type { ReactNode } from 'react'
import {
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
} from '@sim/emcn'
import { SquareArrowUpRight } from '@sim/emcn/icons'
import { SIM_DOCS_URL } from '@sim/utils/site'
import { LoadingStatus } from '@/components/ui/loading-status'
import type { PeopleSyncIssuePreview, PeopleSyncStatus } from '@/lib/api/contracts/people-sync'
import { countLabel } from '@/lib/core/utils/count-label'
import {
  adminConsoleUrl,
  DIRECTORY_SOURCE_TEXT,
  emailProblem,
  ISSUE_CATEGORY_LABELS,
} from '@/lib/people/sync/issue-text'
import { useExportPeopleSyncIssues, usePeopleSyncIssues } from '@/hooks/queries/people-sync'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const listFormat = new Intl.ListFormat(undefined, { type: 'conjunction' })
/** How the sync treats each kind of warning and how to fix it at the source. */
const WARNINGS_DOCS_URL = `${SIM_DOCS_URL}/search/people#review-sync-warnings`
const ROW_CLASS = 'flex flex-col gap-0.5 px-3 py-2'

/** The warnings the dialog leaves to the export: emails settled by username, and changed accounts. */
function exportOnlyText({ resolved, changed }: PeopleSyncStatus['issueCounts']) {
  const parts = [
    resolved > 0 && `${countLabel(resolved, 'shared email')} resolved automatically`,
    changed > 0 && `${countLabel(changed, 'account')} published with a field or manager left out`,
  ].filter((part): part is string => Boolean(part))
  return parts.length ? `The CSV export also lists ${listFormat.format(parts)}.` : null
}

interface WarningSectionProps {
  title: string
  total: number
  issues: readonly PeopleSyncIssuePreview[]
  sync: PeopleSyncStatus
  /** Text after the problem, such as when the account was frozen. */
  note?: (issue: PeopleSyncIssuePreview) => ReactNode
}

/** One category's first accounts: name, what identifies it in the source, and its problem. */
function WarningSection({ title, total, issues, sync, note }: WarningSectionProps) {
  const sourceName = DIRECTORY_SOURCE_TEXT[sync.source]
  const more = total - issues.length
  return (
    <ChipModalField type='custom' title={`${title} (${total.toLocaleString()})`}>
      {() => (
        <ul className='flex flex-col divide-y divide-[var(--border)] rounded-sm border border-[var(--border)]'>
          {issues.map((issue) => {
            const href = adminConsoleUrl(
              sync.source,
              sync.domain ?? sync.tenantId,
              issue.externalId
            )
            const detail = [issue.login, issue.title].filter(Boolean).join(' · ')
            return (
              <li key={issue.externalId} className={ROW_CLASS}>
                <div className='flex items-center gap-2'>
                  <span className='min-w-0 text-sm break-words text-[var(--text-body)]'>
                    {issue.name}
                  </span>
                  {href && (
                    <ChipLink
                      href={href}
                      target='_blank'
                      rel='noopener noreferrer'
                      leftIcon={SquareArrowUpRight}
                      aria-label={`Open ${issue.name} in ${sourceName}`}
                      className='ml-auto shrink-0'
                    />
                  )}
                </div>
                {detail && (
                  <span className='text-caption break-all text-[var(--text-muted)]'>{detail}</span>
                )}
                <span className='text-caption text-[var(--text-body)]'>
                  {emailProblem(issue, sourceName)}
                  {note?.(issue)}
                </span>
              </li>
            )
          })}
          {more > 0 && (
            <li className={cn(ROW_CLASS, 'text-caption text-[var(--text-muted)]')}>
              and {countLabel(more, 'more account')}
            </li>
          )}
        </ul>
      )}
    </ChipModalField>
  )
}

interface DirectorySyncWarningsProps {
  organizationId: string
  sync: PeopleSyncStatus
  onBack: () => void
  onClose: () => void
}

/**
 * The accounts the last sync froze at their last synced details or skipped, the first few of each,
 * and a CSV export of every warning, including emails settled by username and changed accounts.
 */
export function DirectorySyncWarnings({
  organizationId,
  sync,
  onBack,
  onClose,
}: DirectorySyncWarningsProps) {
  const query = usePeopleSyncIssues(organizationId)
  const exportIssues = useExportPeopleSyncIssues(organizationId)
  const counts = sync.issueCounts
  const total = counts.resolved + counts.kept + counts.skipped + counts.changed
  const exportOnly = exportOnlyText(counts)
  const title = 'Sync warnings'

  return (
    <ChipModal open onOpenChange={(open) => !open && onClose()} srTitle={title}>
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {query.isPending ? (
          <LoadingStatus>Loading sync warnings…</LoadingStatus>
        ) : query.isError ? (
          <ChipModalError>{query.error.message}</ChipModalError>
        ) : total === 0 ? (
          <ChipModalDescription>The last sync had no warnings.</ChipModalDescription>
        ) : (
          <>
            {counts.kept > 0 && (
              <WarningSection
                title={ISSUE_CATEGORY_LABELS.kept}
                total={counts.kept}
                issues={query.data.kept}
                sync={sync}
                note={(issue) => (
                  <>
                    . Since{' '}
                    <time dateTime={issue.since}>{dateFormat.format(new Date(issue.since))}</time>
                  </>
                )}
              />
            )}
            {counts.skipped > 0 && (
              <WarningSection
                title={ISSUE_CATEGORY_LABELS.skipped}
                total={counts.skipped}
                issues={query.data.skipped}
                sync={sync}
              />
            )}
            {exportOnly && <ChipModalDescription>{exportOnly}</ChipModalDescription>}
          </>
        )}
      </ChipModalBody>
      <ChipModalFooter
        secondaryActions={[
          {
            custom: (
              <ChipLink href={WARNINGS_DOCS_URL} target='_blank' rel='noopener noreferrer'>
                How warnings work
              </ChipLink>
            ),
          },
        ]}
        onCancel={onBack}
        cancelLabel='Back'
        primaryAction={{
          label: exportIssues.isPending ? 'Exporting...' : 'Export CSV',
          onClick: () => exportIssues.mutate(),
          disabled: exportIssues.isPending || total === 0,
        }}
      />
    </ChipModal>
  )
}
