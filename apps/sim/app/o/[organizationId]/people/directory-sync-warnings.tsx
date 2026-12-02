import { type ReactNode, useState } from 'react'
import {
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  InfoCard,
  toast,
} from '@sim/emcn'
import { SquareArrowUpRight } from '@sim/emcn/icons'
import { SIM_DOCS_URL } from '@sim/utils/site'
import { requestRaw } from '@/lib/api/client/request'
import {
  exportPeopleSyncIssuesContract,
  type PeopleSyncIssue,
  type PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'
import { adminConsoleUrl, DIRECTORY_SOURCE_TEXT, emailProblem } from '@/lib/people/sync/issue-text'
import { saveBlob } from '@/lib/uploads/client/download'
import { usePeopleSyncIssues } from '@/hooks/queries/people-sync'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const listFormat = new Intl.ListFormat(undefined, { type: 'conjunction' })
/** How the sync treats each kind of warning and how to fix it at the source. */
const WARNINGS_DOCS_URL = `${SIM_DOCS_URL}/search/people#review-sync-warnings`
const LIST_CLASS = 'flex flex-col divide-y divide-[var(--border)]'
const ROW_CLASS = 'flex flex-col gap-0.5 px-3 py-2'

/** The source sign-in name and title that tell two accounts with the same name apart. */
function accountDetail(issue: PeopleSyncIssue) {
  return [issue.login, issue.title].filter(Boolean).join(' · ')
}

function sectionTitle(label: string, count: number) {
  return (
    <span className='flex items-center gap-1.5'>
      {label}
      <span className='text-[var(--text-muted)]'>{count.toLocaleString()}</span>
    </span>
  )
}

/** "6 more accounts in the CSV export", or nothing when the preview holds every one. */
function MoreInExport({ shown, total }: { shown: number; total: number }) {
  const more = total - shown
  if (more <= 0) return null
  return (
    <p className='px-1 text-[var(--text-muted)] text-caption'>
      {`${more.toLocaleString()} more ${more === 1 ? 'account' : 'accounts'} in the CSV export`}
    </p>
  )
}

function plural(count: number, one: string, many: string) {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

/** The warnings the dialog leaves to the export: emails settled by username, and changed accounts. */
function exportOnlyText({ resolved, changed }: PeopleSyncStatus['issueCounts']) {
  const parts = [
    resolved > 0 && `${plural(resolved, 'shared email', 'shared emails')} resolved automatically`,
    changed > 0 &&
      `${plural(changed, 'account', 'accounts')} published with a field or manager left out`,
  ].filter((part): part is string => Boolean(part))
  return parts.length ? `The CSV export also lists ${listFormat.format(parts)}.` : null
}

interface WarningRowProps {
  name: string
  detail?: string
  reason?: ReactNode
  badge?: ReactNode
  /** The account's page in the source's admin console, when Sim can address it. */
  href?: string | null
  sourceName?: string
}

/** One account: its name, what identifies it in the source, and what the sync did with it. */
function WarningRow({ name, detail, reason, badge, href, sourceName }: WarningRowProps) {
  return (
    <li className={ROW_CLASS}>
      <div className='flex items-center gap-2'>
        <span className='min-w-0 break-words text-[var(--text-body)] text-small'>{name}</span>
        {badge}
        {href && (
          <a
            href={href}
            target='_blank'
            rel='noopener noreferrer'
            aria-label={`Open ${name} in ${sourceName}`}
            className='ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap text-[var(--text-muted)] text-caption transition-colors hover:text-[var(--text-body)]'
          >
            {sourceName}
            <SquareArrowUpRight className='size-[12px]' />
          </a>
        )}
      </div>
      {detail && <span className='break-all text-[var(--text-muted)] text-caption'>{detail}</span>}
      {reason && <span className='text-[var(--text-secondary)] text-caption'>{reason}</span>}
    </li>
  )
}

const SOURCE_LINK_LABELS = { okta: 'Okta', entra: 'Entra', scim: 'Source' } as const

interface DirectorySyncWarningsProps {
  organizationId: string
  sync: PeopleSyncStatus
  onBack: () => void
  onClose: () => void
}

/**
 * The accounts the last sync skipped or froze at their last synced details, the first few of each, and
 * a CSV export of every warning, including emails settled by username and changed accounts.
 */
export function DirectorySyncWarnings({
  organizationId,
  sync,
  onBack,
  onClose,
}: DirectorySyncWarningsProps) {
  const query = usePeopleSyncIssues(organizationId)
  const [exporting, setExporting] = useState(false)
  const issues = query.data ?? []
  const kept = issues.filter((issue) => issue.keptPrevious)
  const skipped = issues.filter((issue) => !issue.keptPrevious)
  const counts = sync.issueCounts
  const sourceText = DIRECTORY_SOURCE_TEXT[sync.source]
  const linkLabel = SOURCE_LINK_LABELS[sync.source]
  const target = sync.domain ?? sync.tenantId
  const consoleUrl = (issue: PeopleSyncIssue) =>
    adminConsoleUrl(sync.source, target, issue.externalId)
  const total = counts.resolved + counts.kept + counts.skipped + counts.changed
  const exportOnly = exportOnlyText(counts)
  const title = 'Sync warnings'

  const exportWarnings = async () => {
    setExporting(true)
    try {
      const response = await requestRaw(exportPeopleSyncIssuesContract, {
        params: { id: organizationId },
      })
      if (response.headers.get('X-Export-Truncated') === '1')
        toast.info('The export holds the first 100,000 warnings.')
      saveBlob(
        await response.blob(),
        `directory-sync-warnings-${new Date().toISOString().slice(0, 10)}.csv`
      )
    } catch {
      toast.error('Could not export sync warnings.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <ChipModal open onOpenChange={(open) => !open && onClose()} srTitle={title}>
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {query.isPending ? (
          <ChipModalDescription>Loading sync warnings…</ChipModalDescription>
        ) : query.isError ? (
          <ChipModalError>{query.error.message}</ChipModalError>
        ) : total === 0 ? (
          <ChipModalDescription>
            The last sync published every account as read.
          </ChipModalDescription>
        ) : (
          <>
            {counts.kept > 0 && (
              <ChipModalField
                type='custom'
                title={sectionTitle('Frozen since last sync', counts.kept)}
              >
                {() => (
                  <div className='flex flex-col gap-2'>
                    <InfoCard>
                      <ul className={LIST_CLASS}>
                        {kept.map((issue) => (
                          <WarningRow
                            key={issue.externalId}
                            name={issue.name}
                            detail={accountDetail(issue)}
                            href={consoleUrl(issue)}
                            sourceName={linkLabel}
                            reason={
                              <>
                                {emailProblem(issue, sourceText)}. Since{' '}
                                <time dateTime={issue.since}>
                                  {dateFormat.format(new Date(issue.since))}
                                </time>
                              </>
                            }
                          />
                        ))}
                      </ul>
                    </InfoCard>
                    <MoreInExport shown={kept.length} total={counts.kept} />
                  </div>
                )}
              </ChipModalField>
            )}
            {counts.skipped > 0 && (
              <ChipModalField type='custom' title={sectionTitle('Skipped', counts.skipped)}>
                {() => (
                  <div className='flex flex-col gap-2'>
                    <InfoCard>
                      <ul className={LIST_CLASS}>
                        {skipped.map((issue) => (
                          <WarningRow
                            key={issue.externalId}
                            name={issue.name}
                            detail={accountDetail(issue)}
                            href={consoleUrl(issue)}
                            sourceName={linkLabel}
                            reason={emailProblem(issue, sourceText)}
                          />
                        ))}
                      </ul>
                    </InfoCard>
                    <MoreInExport shown={skipped.length} total={counts.skipped} />
                  </div>
                )}
              </ChipModalField>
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
          label: 'Export CSV',
          onClick: () => void exportWarnings(),
          disabled: exporting || total === 0,
        }}
      />
    </ChipModal>
  )
}
