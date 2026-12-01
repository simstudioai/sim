import { useState } from 'react'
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
} from '@sim/emcn'
import type { DirectoryIssueField, PeopleSyncIssue } from '@/lib/api/contracts/people-sync'
import { usePeopleSyncIssues } from '@/hooks/queries/people-sync'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const FIELD_LABELS: Record<DirectoryIssueField, string> = {
  title: 'title',
  department: 'department',
  location: 'location',
  manager: 'manager',
}
const LIST_CLASS = 'flex flex-col gap-2 text-small'
const CARD_CLASS = 'flex flex-col gap-2 rounded-lg border border-[var(--border)] p-2 text-small'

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

function accountLabel(issue: PeopleSyncIssue) {
  return [issue.name, issue.login, issue.title].filter(Boolean).join(' · ')
}

function emailProblem(issue: PeopleSyncIssue, source: string) {
  return issue.email ? `Email is not valid: ${issue.email}` : `No email in ${source}`
}

function changeDescription(issues: readonly PeopleSyncIssue[]) {
  const fields = issues.flatMap((issue) => issue.fields.map((field) => FIELD_LABELS[field]))
  return [
    fields.length > 0 && `Not synced, too long or not text: ${fields.join(', ')}`,
    issues.some((issue) => issue.kind === 'manager_cleared') &&
      'Manager removed to break a reporting loop',
  ]
    .filter(Boolean)
    .join('. ')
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
                  <div className={LIST_CLASS}>
                    {sections.review.map(({ email, accounts }) => (
                      <section key={email} className={CARD_CLASS} aria-label={email}>
                        <p className='break-all text-[var(--text-body)]'>{email}</p>
                        <ul className='flex flex-col gap-1'>
                          {accounts.map((account) => (
                            <li
                              key={account.externalId}
                              className='flex flex-wrap items-center gap-2'
                            >
                              <span className='break-words text-[var(--text-body)]'>
                                {accountLabel(account)}
                              </span>
                              {account.keptPrevious && (
                                <Badge variant='gray'>Showing previous details</Badge>
                              )}
                            </li>
                          ))}
                        </ul>
                        <p className='text-[var(--text-muted)]'>
                          In {sourceName}, give each account its own email, or make this email the
                          username of the account that should use it.
                        </p>
                      </section>
                    ))}
                  </div>
                )}
              </ChipModalField>
            )}
            {sections.resolved.length > 0 && (
              <ChipModalField type='custom' title='Resolved automatically'>
                {() => (
                  <div className={LIST_CLASS}>
                    <div>
                      <Chip
                        aria-expanded={showResolved}
                        onClick={() => setShowResolved((shown) => !shown)}
                      >
                        {showResolved
                          ? 'Hide'
                          : `Show ${sections.resolved.length.toLocaleString()} shared ${
                              sections.resolved.length === 1 ? 'email' : 'emails'
                            }`}
                      </Chip>
                    </div>
                    {showResolved && (
                      <ul className={LIST_CLASS}>
                        {sections.resolved.map(({ email, accounts }) => (
                          <li key={email} className='flex flex-col gap-0.5'>
                            <span className='break-all text-[var(--text-body)]'>{email}</span>
                            <span className='text-[var(--text-muted)]'>
                              {accounts[0]?.chosenName
                                ? `Using ${accounts[0].chosenName}, whose username matches. `
                                : ''}
                              Left out: {accounts.map(accountLabel).join('; ')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </ChipModalField>
            )}
            {sections.kept.length > 0 && (
              <ChipModalField type='custom' title='Showing previous details'>
                {() => (
                  <ul className={LIST_CLASS}>
                    {sections.kept.map((issue) => (
                      <li key={issue.externalId} className='flex flex-col gap-0.5'>
                        <span className='break-words text-[var(--text-body)]'>
                          {accountLabel(issue)}
                        </span>
                        <span className='break-all text-[var(--text-muted)]'>
                          {emailProblem(issue, sourceName)}. Since{' '}
                          <time dateTime={issue.since}>
                            {dateFormat.format(new Date(issue.since))}
                          </time>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </ChipModalField>
            )}
            {sections.skipped.length > 0 && (
              <ChipModalField type='custom' title='Skipped'>
                {() => (
                  <ul className={LIST_CLASS}>
                    {sections.skipped.map((issue) => (
                      <li key={issue.externalId} className='flex flex-col gap-0.5'>
                        <span className='break-words text-[var(--text-body)]'>
                          {accountLabel(issue)}
                        </span>
                        <span className='break-all text-[var(--text-muted)]'>
                          {emailProblem(issue, sourceName)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </ChipModalField>
            )}
            {sections.changed.length > 0 && (
              <ChipModalField type='custom' title='Changed'>
                {() => (
                  <ul className={LIST_CLASS}>
                    {sections.changed.map((issues) => (
                      <li key={issues[0].externalId} className='flex flex-col gap-0.5'>
                        <span className='break-words text-[var(--text-body)]'>
                          {[issues[0].name, issues[0].email].filter(Boolean).join(' · ')}
                        </span>
                        <span className='text-[var(--text-muted)]'>
                          {changeDescription(issues)}
                        </span>
                      </li>
                    ))}
                  </ul>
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
