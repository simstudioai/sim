'use client'

import { useMemo, useState } from 'react'
import {
  Badge,
  Chip,
  ChipCopyInput,
  ChipDatePicker,
  ChipDropdown,
  ChipInput,
  ChipLink,
  ChipTabs,
  ChipTimePicker,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { formatDateTime } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  mothershipParsers,
  type MothershipTab,
  mothershipUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/mothership/search-params'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  type MothershipEnv,
  useGenerateLicense,
  useMothershipLicenses,
  useMothershipRequests,
  useMothershipUserBreakdown,
} from '@/hooks/queries/mothership-admin'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const TABS: { value: MothershipTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'licenses', label: 'Licenses' },
  { value: 'byok', label: 'BYOK' },
]

const ENV_OPTIONS: { value: MothershipEnv; label: string }[] = [
  { value: 'dev', label: 'Dev' },
  { value: 'staging', label: 'Staging' },
  { value: 'prod', label: 'Prod' },
]

/** A local `YYYY-MM-DDTHH:mm`, the form the date and time pickers read and write. */
function toLocalDateTime(date: Date) {
  const pad = (part: number) => part.toString().padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function defaultTimeRange() {
  const end = new Date()
  const start = new Date(end)
  start.setDate(start.getDate() - 7)
  return { start: toLocalDateTime(start), end: toLocalDateTime(end) }
}

function toRFC3339(local: string) {
  if (!local) return ''
  return new Date(local).toISOString()
}

function formatCost(cost: number) {
  return `$${cost.toFixed(4)}`
}

function formatDate(d: string | null | undefined) {
  if (!d) return '—'
  const date = new Date(d)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDateTime(date)
}

/**
 * Mothership operations — usage, licenses and BYOK lookups for one environment. Rendered by
 * Admin while super-user mode is on.
 */
export function Mothership() {
  const [{ tab: activeTab, env: environment }, setMothershipParams] = useQueryStates(
    mothershipParsers,
    mothershipUrlKeys
  )
  const defaults = useMemo(() => defaultTimeRange(), [])
  const [start, setStart] = useState(defaults.start)
  const [end, setEnd] = useState(defaults.end)
  const requestLeave = useSettingsDirtyStore((state) => state.requestLeave)

  return (
    <>
      <SettingsSection label='Mothership'>
        <div className='flex flex-col gap-3'>
          <SettingsRow label='Environment' description='Which Mothership to read and manage.'>
            <ChipDropdown
              align='start'
              matchTriggerWidth={false}
              value={environment}
              onChange={(value) => {
                if (value !== environment)
                  requestLeave(() => {
                    void setMothershipParams({ env: value as MothershipEnv })
                  })
              }}
              placeholder='Select environment'
              options={ENV_OPTIONS}
            />
          </SettingsRow>
          <ChipTabs
            aria-label='Mothership views'
            options={TABS}
            value={activeTab}
            onChange={(value) => {
              if (value !== activeTab)
                requestLeave(() => {
                  void setMothershipParams({ tab: value })
                })
            }}
          />
          {activeTab === 'overview' && (
            <>
              <DateTimeRow label='From' value={start} onChange={setStart} />
              <DateTimeRow label='To' value={end} onChange={setEnd} />
            </>
          )}
        </div>
      </SettingsSection>

      {activeTab === 'overview' && (
        <OverviewTab environment={environment} start={toRFC3339(start)} end={toRFC3339(end)} />
      )}
      {activeTab === 'licenses' && <LicensesTab environment={environment} />}
      {activeTab === 'byok' && <ByokTab />}
    </>
  )
}

interface DateTimeRowProps {
  label: string
  /** A local `YYYY-MM-DDTHH:mm`. */
  value: string
  onChange: (value: string) => void
}

function DateTimeRow({ label, value, onChange }: DateTimeRowProps) {
  const [date, time] = value.split('T')
  return (
    <SettingsRow label={label}>
      <ChipDatePicker value={date} onChange={(nextDate) => onChange(`${nextDate}T${time}`)} />
      <ChipTimePicker value={time} onChange={(nextTime) => onChange(`${date}T${nextTime}`)} />
    </SettingsRow>
  )
}

function ByokTab() {
  const [targetWorkspaceId, setTargetWorkspaceId] = useState('')
  const workspaceId = targetWorkspaceId.trim()
  return (
    <SettingsSection label='BYOK'>
      <SettingsRow
        label='Target workspace'
        description="Mothership uses the enterprise workspace's Anthropic key from Sim BYOK settings, including keys inherited from its organization."
      >
        <ChipInput
          value={targetWorkspaceId}
          onChange={(event) => setTargetWorkspaceId(event.target.value)}
          placeholder='Workspace ID'
          className='w-60'
        />
        {workspaceId && (
          <ChipLink
            href={`/workspace/${encodeURIComponent(workspaceId)}/settings/byok`}
            prefetch={false}
          >
            Manage keys
          </ChipLink>
        )}
      </SettingsRow>
    </SettingsSection>
  )
}

function OverviewTab({
  environment,
  start,
  end,
}: {
  environment: MothershipEnv
  start: string
  end: string
}) {
  const breakdownQuery = useMothershipUserBreakdown(environment, start, end)
  const requestsQuery = useMothershipRequests(environment, start, end)
  const { data: breakdown } = breakdownQuery
  const { data: requests } = requestsQuery

  if (breakdownQuery.isError && !breakdown)
    return (
      <SettingsQueryErrorState
        error={breakdownQuery.error}
        fallback='Failed to load Mothership usage'
        isRetrying={breakdownQuery.isFetching}
        onRetry={() => void breakdownQuery.refetch()}
      />
    )

  return (
    <>
      <div className='grid grid-cols-4 gap-3'>
        <StatCard label='Total requests' value={breakdown?.total_requests} />
        <StatCard label='Unique users' value={breakdown?.total_users} />
        <StatCard
          label='Total cost'
          value={
            breakdown?.users
              ? formatCost(
                  breakdown.users.reduce(
                    (s: number, u: { total_cost: number }) => s + u.total_cost,
                    0
                  )
                )
              : undefined
          }
        />
        <StatCard
          label='Avg cost per request'
          value={
            breakdown?.total_requests && breakdown.users
              ? formatCost(
                  breakdown.users.reduce(
                    (s: number, u: { total_cost: number }) => s + u.total_cost,
                    0
                  ) / breakdown.total_requests
                )
              : undefined
          }
        />
      </div>

      {breakdown?.users && (
        <SettingsSection label='User breakdown'>
          <div className='-mx-2'>
            <Table variant='list'>
              <TableHeader>
                <TableRow>
                  <TableHead scope='col'>User ID</TableHead>
                  <TableHead scope='col' className='text-right'>
                    Requests
                  </TableHead>
                  <TableHead scope='col' className='text-right'>
                    Cost
                  </TableHead>
                  <TableHead scope='col' className='text-right whitespace-nowrap'>
                    Last request
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {breakdown.users.map(
                  (u: {
                    user_id: string
                    request_count: number
                    total_cost: number
                    last_request: string
                  }) => (
                    <TableRow key={u.user_id}>
                      <TableCell className='font-mono text-[var(--text-primary)]'>
                        {u.user_id}
                      </TableCell>
                      <TableCell className='text-right tabular-nums'>{u.request_count}</TableCell>
                      <TableCell className='text-right tabular-nums'>
                        {formatCost(u.total_cost)}
                      </TableCell>
                      <TableCell className='text-right whitespace-nowrap'>
                        {formatDate(u.last_request)}
                      </TableCell>
                    </TableRow>
                  )
                )}
              </TableBody>
            </Table>
          </div>
        </SettingsSection>
      )}

      {(requests || requestsQuery.isError) && (
        <SettingsSection label='Recent requests'>
          {requestsQuery.isError && !requests && (
            <SettingsQueryErrorState
              error={requestsQuery.error}
              fallback='Failed to load recent requests'
              isRetrying={requestsQuery.isFetching}
              onRetry={() => void requestsQuery.refetch()}
              variant='inline'
            />
          )}
          {requests?.requests && (
            <div className='-mx-2 max-h-80 overflow-auto'>
              <Table variant='list'>
                <TableHeader>
                  <TableRow>
                    <TableHead scope='col' className='whitespace-nowrap'>
                      Request ID
                    </TableHead>
                    <TableHead scope='col'>Model</TableHead>
                    <TableHead scope='col' className='text-right'>
                      Duration
                    </TableHead>
                    <TableHead scope='col' className='text-right'>
                      Cost
                    </TableHead>
                    <TableHead scope='col' className='text-right'>
                      Tools
                    </TableHead>
                    <TableHead scope='col' className='text-right'>
                      Status
                    </TableHead>
                    <TableHead scope='col' className='text-right'>
                      Time
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {requests.requests
                    .slice(0, 100)
                    .map(
                      (r: {
                        request_id: string
                        model: string
                        duration_ms: number
                        billed_total_cost: number
                        tool_call_count: number
                        error: boolean
                        aborted: boolean
                        created_at: string
                      }) => (
                        <TableRow key={r.request_id}>
                          <TableCell className='font-mono text-[var(--text-primary)]'>
                            {r.request_id ?? '—'}
                          </TableCell>
                          <TableCell>{(r.model ?? '').replace('claude-', '')}</TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {r.duration_ms ? `${(r.duration_ms / 1000).toFixed(1)}s` : '—'}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatCost(r.billed_total_cost ?? 0)}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {r.tool_call_count ?? 0}
                          </TableCell>
                          <TableCell className='text-right'>
                            {r.error ? (
                              <Badge variant='red'>Error</Badge>
                            ) : r.aborted ? (
                              <Badge variant='amber'>Abort</Badge>
                            ) : (
                              <Badge variant='green'>OK</Badge>
                            )}
                          </TableCell>
                          <TableCell className='text-right whitespace-nowrap'>
                            {formatDate(r.created_at)}
                          </TableCell>
                        </TableRow>
                      )
                    )}
                </TableBody>
              </Table>
            </div>
          )}
        </SettingsSection>
      )}
    </>
  )
}

function LicensesTab({ environment }: { environment: MothershipEnv }) {
  const licensesQuery = useMothershipLicenses(environment)
  const { data } = licensesQuery
  const generateLicense = useGenerateLicense(environment)
  const [newName, setNewName] = useState('')
  const [newExpiry, setNewExpiry] = useState('')
  const [approvalReference, setApprovalReference] = useState('')
  const [generatedKey, setGeneratedKey] = useState<string | null>(null)
  const resetForm = () => {
    setNewName('')
    setNewExpiry('')
    setApprovalReference('')
  }
  useSettingsUnsavedGuard({
    isDirty: Boolean(newName.trim() || newExpiry || approvalReference.trim() || generatedKey),
    navigationBlocked: generateLicense.isPending,
    onDiscard: () => {
      resetForm()
      setGeneratedKey(null)
    },
  })

  const handleGenerate = () => {
    if (!newName.trim() || !approvalReference.trim() || generateLicense.isPending || generatedKey)
      return
    generateLicense.mutate(
      {
        name: newName.trim(),
        approvalReference: approvalReference.trim(),
        ...(newExpiry ? { expirationDate: newExpiry } : {}),
      },
      {
        onSuccess: (result) => {
          setGeneratedKey(result.license_key)
          resetForm()
        },
      }
    )
  }

  return (
    <>
      <SettingsSection label='Generate license'>
        <div className='flex flex-col gap-3'>
          <SettingsRow label='Enterprise name'>
            <ChipInput
              disabled={generateLicense.isPending}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder='e.g. Acme Corp'
              className='w-60'
            />
          </SettingsRow>
          <SettingsRow label='Approval reference'>
            <ChipInput
              disabled={generateLicense.isPending}
              value={approvalReference}
              onChange={(event) => setApprovalReference(event.target.value)}
              placeholder='Signed order form or written approval'
              className='w-60'
            />
          </SettingsRow>
          <SettingsRow label='Expiration (optional)'>
            <ChipInput
              disabled={generateLicense.isPending}
              type='date'
              value={newExpiry}
              onChange={(e) => setNewExpiry(e.target.value)}
              className='w-60'
            />
          </SettingsRow>
          <div className='flex justify-end'>
            <Chip
              variant='primary'
              onClick={handleGenerate}
              disabled={
                generateLicense.isPending ||
                Boolean(generatedKey) ||
                !newName.trim() ||
                !approvalReference.trim()
              }
            >
              {generateLicense.isPending ? 'Generating…' : 'Generate'}
            </Chip>
          </div>

          {generatedKey && (
            <div className='flex flex-col gap-2'>
              <p className='text-sm text-[var(--text-primary)]'>License key (only shown once)</p>
              <div className='flex items-center gap-2'>
                <ChipCopyInput
                  value={generatedKey}
                  copyLabel='Copy license key'
                  className='flex-1'
                />
                <Chip onClick={() => setGeneratedKey(null)}>Done</Chip>
              </div>
            </div>
          )}

          {generateLicense.error && (
            <p className='text-caption text-[var(--text-error)]'>{generateLicense.error.message}</p>
          )}
        </div>
      </SettingsSection>

      <SettingsSection label='Licenses'>
        {licensesQuery.isError && !data && (
          <SettingsQueryErrorState
            error={licensesQuery.error}
            fallback='Failed to load licenses'
            isRetrying={licensesQuery.isFetching}
            onRetry={() => void licensesQuery.refetch()}
            variant='inline'
          />
        )}
        {data?.licenses &&
          (data.licenses.length === 0 ? (
            <SettingsEmptyState variant='inline'>No licenses yet</SettingsEmptyState>
          ) : (
            <div className='-mx-2'>
              <Table variant='list'>
                <TableHeader>
                  <TableRow>
                    <TableHead scope='col'>Name</TableHead>
                    <TableHead scope='col' className='text-right'>
                      Validations
                    </TableHead>
                    <TableHead scope='col' className='text-right'>
                      Expiration
                    </TableHead>
                    <TableHead scope='col' className='text-right'>
                      Created
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.licenses.map(
                    (lic: {
                      id: string
                      name: string
                      count: number
                      expiration_date?: string
                      created_at: string
                    }) => (
                      <TableRow key={lic.id}>
                        <TableCell className='text-sm text-[var(--text-primary)]'>
                          {lic.name}
                        </TableCell>
                        <TableCell className='text-right tabular-nums'>{lic.count}</TableCell>
                        <TableCell className='text-right whitespace-nowrap'>
                          {lic.expiration_date ? formatDate(lic.expiration_date) : 'Never'}
                        </TableCell>
                        <TableCell className='text-right whitespace-nowrap'>
                          {formatDate(lic.created_at)}
                        </TableCell>
                      </TableRow>
                    )
                  )}
                </TableBody>
              </Table>
            </div>
          ))}
      </SettingsSection>
    </>
  )
}

interface StatCardProps {
  label: string
  /** Absent while loading or when there is nothing to count: shows "—". */
  value?: string | number
}

function StatCard({ label, value }: StatCardProps) {
  return (
    <div className='flex flex-col gap-0.5 rounded-2xl bg-[var(--surface-5)] px-4 py-2.5'>
      <p className='text-caption leading-[18px] text-[var(--text-muted)]'>{label}</p>
      <p className='text-2xl font-medium tracking-[-0.02em] text-[var(--text-primary)] tabular-nums'>
        {loading || value === undefined ? '—' : value}
      </p>
    </div>
  )
}
