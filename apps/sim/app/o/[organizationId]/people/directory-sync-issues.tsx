import { type ReactNode, useState } from 'react'
import {
  Badge,
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  InfoCard,
} from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import type { DirectoryIssueField, PeopleSyncIssue } from '@/lib/api/contracts/people-sync'
import { usePeopleSyncIssues } from '@/hooks/queries/people-sync'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const listFormat = new Intl.ListFormat(undefined, { type: 'conjunction' })
const FIELD_LABELS: Record<DirectoryIssueField, string> = {
  title: 'title',
  department: 'department',
  location: 'location',
  manager: 'manager',
}
const LIST_CLASS = 'flex flex-col divide-y divide-[var(--border)]'
const ROW_CLASS = 'flex flex-col gap-0.5 px-3 py-2'

interface SharedEmail {
  email: string
  accounts: PeopleSyncIssue[]
}

interface IssueSections {
  review: SharedEmail[]
  resolved: SharedEmail[]
  kept: PeopleSyncIssue[]
  skipped: PeopleSyncIssue[]
  changed: PeopleSyncIssue[][]
}

/** Sorts loaded issues into the dialog's sections; a shared email or a person spans pages. */
function sectionIssues(issues: readonly PeopleSyncIssue[]): IssueSections {
  const review = new Map<string, PeopleSyncIssue[]>()
  const resolved = new Map<string, PeopleSyncIssue[]>()
  const changed = new Map<string, PeopleSyncIssue[]>()
  const kept: PeopleSyncIssue[] = []
  const skipped: PeopleSyncIssue[] = []
  for (const issue of issues) {
    if (issue.kind === 'invalid_email') {
      if (issue.keptPrevious) kept.push(issue)
      else skipped.push(issue)
      continue
    }
    const [groups, key] =
      issue.kind === 'duplicate_email'
        ? [issue.resolution === 'needs_review' ? review : resolved, issue.email ?? '']
        : [changed, issue.externalId]
    const group = groups.get(key)
    if (group) group.push(issue)
    else groups.set(key, [issue])
  }
  const shared = (groups: Map<string, PeopleSyncIssue[]>) =>
    [...groups].map(([email, accounts]) => ({ email, accounts }))
  return {
    review: shared(review),
    resolved: shared(resolved),
    kept,
    skipped,
    changed: [...changed.values()],
  }
}

/** The source sign-in name and title that tell two accounts with the same name apart. */
function accountDetail(issue: PeopleSyncIssue) {
  return [issue.login, issue.title].filter(Boolean).join(' · ')
}

function emailProblem(issue: PeopleSyncIssue, source: string) {
  return issue.email ? `Email not valid: ${issue.email}` : `No email in ${source}`
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function changeDescription(issues: readonly PeopleSyncIssue[]) {
  const cleared = issues.filter((issue) => issue.kind === 'field_cleared')
  const fields = cleared.flatMap((issue) => issue.fields.map((field) => FIELD_LABELS[field]))
  const kept = cleared.some((issue) => issue.keptPrevious)
  return [
    fields.length > 0 &&
      `${capitalize(listFormat.format(fields))} ${
        kept ? 'kept from the last sync' : 'left empty'
      }: too long or not text`,
    issues.some((issue) => issue.kind === 'manager_cleared') &&
      'Manager removed to break a reporting loop',
  ]
    .filter(Boolean)
    .join('. ')
}

interface IssueRowProps {
  name: string
  detail?: string
  reason?: ReactNode
  badge?: ReactNode
}

/** One account: its name, what identifies it in the source, and what the sync did with it. */
function IssueRow({ name, detail, reason, badge }: IssueRowProps) {
  return (
    <li className={ROW_CLASS}>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='break-words text-[var(--text-body)] text-small'>{name}</span>
        {badge}
      </div>
      {detail && <span className='break-all text-[var(--text-muted)] text-caption'>{detail}</span>}
      {reason && <span className='text-[var(--text-secondary)] text-caption'>{reason}</span>}
    </li>
  )
}

interface DirectorySyncIssuesProps {
  organizationId: string
  sourceName: string
  onBack: () => void
  onClose: () => void
}

/** What the last sync skipped, kept or changed, read-only, with how to fix each in the source. */
export function DirectorySyncIssues({
  organizationId,
  sourceName,
  onBack,
  onClose,
}: DirectorySyncIssuesProps) {
  const query = usePeopleSyncIssues(organizationId)
  const [showResolved, setShowResolved] = useState(false)
  const sections = sectionIssues(query.data?.pages.flatMap((page) => page.issues) ?? [])
  const title = 'Sync issues'
  const empty =
    !sections.review.length &&
    !sections.resolved.length &&
    !sections.kept.length &&
    !sections.skipped.length &&
    !sections.changed.length

  return (
    <ChipModal open onOpenChange={(open) => !open && onClose()} srTitle={title}>
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {query.isPending ? (
          <ChipModalDescription>Loading sync issues…</ChipModalDescription>
        ) : query.isError ? (
          <ChipModalError>{query.error.message}</ChipModalError>
        ) : empty ? (
          <ChipModalDescription>
            The last sync published every account as read.
          </ChipModalDescription>
        ) : (
          <>
            {sections.review.length > 0 && (
              <ChipModalField type='custom' title='Needs review'>
                {() => (
                  <div className='flex flex-col gap-2'>
                    <p className='text-[var(--text-secondary)] text-caption'>
                      In {sourceName}, give each account its own email, or make the email the
                      username of the account that should use it.
                    </p>
                    {sections.review.map(({ email, accounts }) => (
                      <InfoCard key={email}>
                        <section aria-label={email}>
                          <p className='break-all border-[var(--border)] border-b px-3 py-2 text-[var(--text-body)] text-small'>
                            {email}
                          </p>
                          <ul className={LIST_CLASS}>
                            {accounts.map((account) => (
                              <IssueRow
                                key={account.externalId}
                                name={account.name}
                                detail={accountDetail(account)}
                                badge={
                                  account.keptPrevious && (
                                    <Badge variant='gray'>Showing previous details</Badge>
                                  )
                                }
                              />
                            ))}
                          </ul>
                        </section>
                      </InfoCard>
                    ))}
                  </div>
                )}
              </ChipModalField>
            )}
            {sections.resolved.length > 0 && (
              <ChipModalField type='custom' title='Resolved automatically'>
                {() => (
                  <InfoCard>
                    <button
                      type='button'
                      aria-expanded={showResolved}
                      onClick={() => setShowResolved((shown) => !shown)}
                      className='flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[var(--text-body)] text-small'
                    >
                      {`${sections.resolved.length.toLocaleString()} shared ${
                        sections.resolved.length === 1 ? 'email' : 'emails'
                      }`}
                      <ChevronDown
                        className={cn(
                          'size-[14px] text-[var(--text-icon)] transition-transform',
                          showResolved && 'rotate-180'
                        )}
                      />
                    </button>
                    {showResolved && (
                      <ul className={cn(LIST_CLASS, 'border-[var(--border)] border-t')}>
                        {sections.resolved.map(({ email, accounts }) => (
                          <IssueRow
                            key={email}
                            name={email}
                            detail={
                              accounts[0]?.chosenName
                                ? `Using ${accounts[0].chosenName}, whose username matches`
                                : undefined
                            }
                            reason={`Left out: ${accounts
                              .map((account) => account.login ?? account.name)
                              .join(', ')}`}
                          />
                        ))}
                      </ul>
                    )}
                  </InfoCard>
                )}
              </ChipModalField>
            )}
            {sections.kept.length > 0 && (
              <ChipModalField type='custom' title='Showing previous details'>
                {() => (
                  <InfoCard>
                    <ul className={LIST_CLASS}>
                      {sections.kept.map((issue) => (
                        <IssueRow
                          key={issue.externalId}
                          name={issue.name}
                          detail={accountDetail(issue)}
                          reason={
                            <>
                              {emailProblem(issue, sourceName)}. Since{' '}
                              <time dateTime={issue.since}>
                                {dateFormat.format(new Date(issue.since))}
                              </time>
                            </>
                          }
                        />
                      ))}
                    </ul>
                  </InfoCard>
                )}
              </ChipModalField>
            )}
            {sections.skipped.length > 0 && (
              <ChipModalField type='custom' title='Skipped'>
                {() => (
                  <InfoCard>
                    <ul className={LIST_CLASS}>
                      {sections.skipped.map((issue) => (
                        <IssueRow
                          key={issue.externalId}
                          name={issue.name}
                          detail={accountDetail(issue)}
                          reason={emailProblem(issue, sourceName)}
                        />
                      ))}
                    </ul>
                  </InfoCard>
                )}
              </ChipModalField>
            )}
            {sections.changed.length > 0 && (
              <ChipModalField type='custom' title='Changed'>
                {() => (
                  <InfoCard>
                    <ul className={LIST_CLASS}>
                      {sections.changed.map((issues) => (
                        <IssueRow
                          key={issues[0].externalId}
                          name={issues[0].name}
                          detail={issues[0].email ?? undefined}
                          reason={changeDescription(issues)}
                        />
                      ))}
                    </ul>
                  </InfoCard>
                )}
              </ChipModalField>
            )}
            {query.hasNextPage && (
              <div className='px-2'>
                <Chip
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  Load more
                </Chip>
              </div>
            )}
          </>
        )}
      </ChipModalBody>
      <ChipModalFooter onCancel={onBack} cancelLabel='Back' defaultAction='none' />
    </ChipModal>
  )
}
