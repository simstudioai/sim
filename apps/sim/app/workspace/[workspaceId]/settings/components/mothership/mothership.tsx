'use client'

import { useMemo, useState } from 'react'
import {
  Badge,
  Button,
  Chip,
  ChipCopyInput,
  ChipInput,
  ChipModalTabs,
  ChipSelect,
  Label,
  Skeleton,
} from '@sim/emcn'
import { formatDateTime } from '@sim/utils/formatting'
import Link from 'next/link'
import { useQueryStates } from 'nuqs'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  mothershipParsers,
  type MothershipTab,
  mothershipUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/mothership/search-params'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  type MothershipEnv,
  useGenerateLicense,
  useMothershipLicenses,
  useMothershipRequests,
  useMothershipUserBreakdown,
} from '@/hooks/queries/mothership-admin'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const TABS: { id: MothershipTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'licenses', label: 'Licenses' },
  { id: 'byok', label: 'BYOK' },
]

const ENV_OPTIONS: { value: MothershipEnv; label: string }[] = [
  { value: 'dev', label: 'Dev' },
  { value: 'staging', label: 'Staging' },
  { value: 'prod', label: 'Prod' },
]

function defaultTimeRange() {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - 7)
  return {
    start: start.toISOString().slice(0, 16),
    end: end.toISOString().slice(0, 16),
  }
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

function Divider() {
  return <div className='h-px bg-[var(--border)]' />
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className='text-small text-[var(--text-muted)]'>{children}</p>
}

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
    <SettingsPanel>
      <div className='flex flex-col gap-6'>
        <div className='flex items-center gap-2'>
          <Label className='text-sm text-[var(--text-secondary)]'>Environment</Label>
          <ChipSelect
            align='start'
            dropdownWidth={160}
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
        </div>

        <ChipModalTabs
          tabs={TABS.map((tab) => ({ value: tab.id, label: tab.label }))}
          value={activeTab}
          onChange={(value) => {
            if (value !== activeTab)
              requestLeave(() => {
                void setMothershipParams({ tab: value as MothershipTab })
              })
          }}
        />

        <div className='flex items-center gap-3'>
          <div className='flex items-center gap-2'>
            <Label className='text-caption text-[var(--text-secondary)]'>From</Label>
            <ChipInput
              type='datetime-local'
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </div>
          <div className='flex items-center gap-2'>
            <Label className='text-caption text-[var(--text-secondary)]'>To</Label>
            <ChipInput type='datetime-local' value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>

        <Divider />

        {activeTab === 'overview' && (
          <OverviewTab environment={environment} start={toRFC3339(start)} end={toRFC3339(end)} />
        )}
        {activeTab === 'licenses' && <LicensesTab environment={environment} />}
        {activeTab === 'byok' && <ByokTab />}
      </div>
    </SettingsPanel>
  )
}

function ByokTab() {
  const [targetWorkspaceId, setTargetWorkspaceId] = useState('')
  const workspaceId = targetWorkspaceId.trim()
  return (
    <div className='flex flex-col gap-4'>
      <p className='text-sm text-[var(--text-secondary)]'>
        Mothership uses the enterprise workspace's Anthropic key from Sim BYOK settings, including
        keys inherited from its organization.
      </p>
      <div className='flex items-center gap-2'>
        <Label className='text-sm text-[var(--text-secondary)]'>Target workspace</Label>
        <ChipInput
          value={targetWorkspaceId}
          onChange={(event) => setTargetWorkspaceId(event.target.value)}
          placeholder='Workspace ID'
          className='w-[280px]'
        />
      </div>
      {workspaceId && (
        <Link
          href={`/workspace/${encodeURIComponent(workspaceId)}/settings/byok`}
          className='text-sm underline'
        >
          Manage workspace BYOK keys
        </Link>
      )}
    </div>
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
  const { data: breakdown, isLoading: breakdownLoading } = useMothershipUserBreakdown(
    environment,
    start,
    end
  )
  const { data: requests, isLoading: requestsLoading } = useMothershipRequests(
    environment,
    start,
    end
  )

  return (
    <div className='flex flex-col gap-5'>
      <div className='grid grid-cols-4 gap-3'>
        <StatCard
          label='Total requests'
          value={breakdown?.total_requests}
          loading={breakdownLoading}
        />
        <StatCard label='Unique users' value={breakdown?.total_users} loading={breakdownLoading} />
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
          loading={breakdownLoading}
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
          loading={breakdownLoading}
        />
      </div>

      <SectionLabel>User breakdown</SectionLabel>
      {breakdownLoading && (
        <div className='flex flex-col gap-2'>
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className='h-[36px] w-full rounded-md' />
          ))}
        </div>
      )}
      {breakdown?.users && (
        <div className='flex flex-col gap-0.5'>
          <div className='flex items-center gap-3 border-b border-[var(--border)] px-3 py-2 text-caption text-[var(--text-tertiary)]'>
            <span className='flex-1'>User ID</span>
            <span className='w-[100px] text-right'>Requests</span>
            <span className='w-[100px] text-right'>Cost</span>
            <span className='w-[160px] text-right'>Last request</span>
          </div>
          {breakdown.users.map(
            (u: {
              user_id: string
              request_count: number
              total_cost: number
              last_request: string
            }) => (
              <div
                key={u.user_id}
                className='flex items-center gap-3 border-b border-[var(--border)] px-3 py-2 text-small last:border-b-0'
              >
                <span className='flex-1 truncate font-mono text-caption text-[var(--text-primary)]'>
                  {u.user_id}
                </span>
                <span className='w-[100px] text-right text-[var(--text-secondary)]'>
                  {u.request_count}
                </span>
                <span className='w-[100px] text-right text-[var(--text-secondary)]'>
                  {formatCost(u.total_cost)}
                </span>
                <span className='w-[160px] text-right text-caption text-[var(--text-tertiary)]'>
                  {formatDate(u.last_request)}
                </span>
              </div>
            )
          )}
        </div>
      )}

      <Divider />
      <SectionLabel>Recent Requests ({requests?.count ?? '…'})</SectionLabel>
      {requestsLoading && (
        <div className='flex flex-col gap-2'>
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className='h-[36px] w-full rounded-md' />
          ))}
        </div>
      )}
      {requests?.requests && (
        <div className='max-h-[400px] overflow-auto'>
          <div className='flex flex-col gap-0.5'>
            <div className='sticky top-0 z-10 flex items-center gap-3 border-b border-[var(--border)] bg-[var(--surface-1)] px-3 py-2 text-caption text-[var(--text-tertiary)]'>
              <span className='w-[180px]'>Request ID</span>
              <span className='w-[80px]'>Model</span>
              <span className='w-[80px] text-right'>Duration</span>
              <span className='w-[80px] text-right'>Cost</span>
              <span className='w-[60px] text-right'>Tools</span>
              <span className='w-[70px] text-right'>Status</span>
              <span className='flex-1 text-right'>Time</span>
            </div>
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
                  <div
                    key={r.request_id}
                    className='flex items-center gap-3 border-b border-[var(--border)] px-3 py-1.5 text-small last:border-b-0'
                  >
                    <span className='w-[180px] truncate font-mono text-caption text-[var(--text-primary)]'>
                      {r.request_id ?? '—'}
                    </span>
                    <span className='w-[80px] truncate text-caption text-[var(--text-secondary)]'>
                      {(r.model ?? '').replace('claude-', '')}
                    </span>
                    <span className='w-[80px] text-right text-caption text-[var(--text-secondary)]'>
                      {r.duration_ms ? `${(r.duration_ms / 1000).toFixed(1)}s` : '—'}
                    </span>
                    <span className='w-[80px] text-right text-caption text-[var(--text-secondary)]'>
                      {formatCost(r.billed_total_cost ?? 0)}
                    </span>
                    <span className='w-[60px] text-right text-caption text-[var(--text-secondary)]'>
                      {r.tool_call_count ?? 0}
                    </span>
                    <span className='w-[70px] text-right'>
                      {r.error ? (
                        <Badge variant='red'>Error</Badge>
                      ) : r.aborted ? (
                        <Badge variant='amber'>Abort</Badge>
                      ) : (
                        <Badge variant='green'>OK</Badge>
                      )}
                    </span>
                    <span className='flex-1 text-right text-caption text-[var(--text-tertiary)]'>
                      {formatDate(r.created_at)}
                    </span>
                  </div>
                )
              )}
          </div>
        </div>
      )}
    </div>
  )
}

function LicensesTab({ environment }: { environment: MothershipEnv }) {
  const { data, isLoading } = useMothershipLicenses(environment)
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
    <div className='flex flex-col gap-5'>
      <SectionLabel>Generate license</SectionLabel>
      <div className='flex items-end gap-2'>
        <div className='flex flex-col gap-1'>
          <Label className='text-caption text-[var(--text-secondary)]'>Enterprise name</Label>
          <ChipInput
            disabled={generateLicense.isPending}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder='e.g. Acme Corp'
            className='w-[200px]'
          />
        </div>
        <div className='flex flex-col gap-1'>
          <Label className='text-caption text-[var(--text-secondary)]'>Approval reference</Label>
          <ChipInput
            disabled={generateLicense.isPending}
            value={approvalReference}
            onChange={(event) => setApprovalReference(event.target.value)}
            placeholder='Signed order form or written approval'
            className='w-[240px]'
          />
        </div>
        <div className='flex flex-col gap-1'>
          <Label className='text-caption text-[var(--text-secondary)]'>Expiration (optional)</Label>
          <ChipInput
            disabled={generateLicense.isPending}
            type='date'
            value={newExpiry}
            onChange={(e) => setNewExpiry(e.target.value)}
            className='w-[160px]'
          />
        </div>
        <Button
          variant='primary'
          className='h-[32px]'
          onClick={handleGenerate}
          disabled={
            generateLicense.isPending ||
            Boolean(generatedKey) ||
            !newName.trim() ||
            !approvalReference.trim()
          }
        >
          {generateLicense.isPending ? 'Generating...' : 'Generate'}
        </Button>
      </div>

      {generatedKey && (
        <div className='flex flex-col gap-1.5'>
          <p className='text-caption text-[var(--text-secondary)]'>
            License key (only shown once):
          </p>
          <div className='flex items-center gap-2'>
            <ChipCopyInput value={generatedKey} copyLabel='Copy license key' className='flex-1' />
            <Chip onClick={() => setGeneratedKey(null)}>Done</Chip>
          </div>
        </div>
      )}

      {generateLicense.error && (
        <p className='text-small text-[var(--text-error)]'>{generateLicense.error.message}</p>
      )}

      <Divider />
      <SectionLabel>All licenses</SectionLabel>

      {isLoading && (
        <div className='flex flex-col gap-2'>
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className='h-[40px] w-full rounded-md' />
          ))}
        </div>
      )}

      {data?.licenses && (
        <div className='flex flex-col gap-0.5'>
          <div className='flex items-center gap-3 border-b border-[var(--border)] px-3 py-2 text-caption text-[var(--text-tertiary)]'>
            <span className='flex-1'>Name</span>
            <span className='w-[100px] text-right'>Validations</span>
            <span className='w-[140px] text-right'>Expiration</span>
            <span className='w-[140px] text-right'>Created</span>
          </div>
          {data.licenses.length === 0 && (
            <SettingsEmptyState variant='inline'>No licenses found.</SettingsEmptyState>
          )}
          {data.licenses.map(
            (lic: {
              id: string
              name: string
              count: number
              expiration_date?: string
              created_at: string
            }) => (
              <div
                key={lic.id}
                className='flex items-center gap-3 border-b border-[var(--border)] px-3 py-2 text-small last:border-b-0'
              >
                <span className='flex-1 text-[var(--text-primary)]'>{lic.name}</span>
                <span className='w-[100px] text-right text-[var(--text-secondary)]'>
                  {lic.count}
                </span>
                <span className='w-[140px] text-right text-caption text-[var(--text-tertiary)]'>
                  {lic.expiration_date ? formatDate(lic.expiration_date) : 'Never'}
                </span>
                <span className='w-[140px] text-right text-caption text-[var(--text-tertiary)]'>
                  {formatDate(lic.created_at)}
                </span>
              </div>
            )
          )}
        </div>
      )}
    </div>
  )
}

function StatCard({
  label,
  value,
  loading,
}: {
  label: string
  value?: string | number
  loading?: boolean
}) {
  return (
    <div className='rounded-md border border-[var(--border)] p-3'>
      <p className='text-caption text-[var(--text-tertiary)]'>{label}</p>
      {loading ? (
        <Skeleton className='mt-1 h-[24px] w-[80px] rounded-sm' />
      ) : (
        <p className='mt-1 text-lg text-[var(--text-primary)]'>{value ?? '—'}</p>
      )}
    </div>
  )
}
