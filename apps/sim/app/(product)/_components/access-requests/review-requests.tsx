'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Menu } from '@sim/emcn/menu'
import { Pagination } from '@sim/emcn/pagination'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { toast } from '@/lib/toast/sink'
import { ReviewModal } from '@/app/(product)/_components/access-requests/review-modal'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import {
  REQUEST_STATUS_OPTIONS,
  type RequestStatusFilter,
  useRequestsUrl,
  useReviewList,
} from '@/app/(product)/_lib/data/requests'

interface ReviewRequestsProps {
  organizationId: string
}

function emptyTitle(query: string, status: RequestStatusFilter, statusLabel: string | null) {
  if (query) return 'No matching requests'
  if (status === 'pending') return 'No pending requests'
  if (status === 'all') return 'No requests yet'
  return `No ${statusLabel?.toLowerCase()} requests`
}

/**
 * The organization's request policy, then the requests it governs. The list waits for the policy's
 * read, so the policy never lands above a list already on screen.
 */
export function ReviewRequests({ organizationId }: ReviewRequestsProps) {
  const list = useReviewList(organizationId)
  const { params, setParams } = useRequestsUrl(true)
  const { settings } = list
  const reviewId = params['request-id']
  return (
    <>
      {settings.loading ? null : (
        <>
          {settings.error ? (
            <FailureNotice
              title='Unable to load request settings'
              message={settings.error.message}
              retrying={settings.fetching}
              onRetry={settings.retry}
            />
          ) : (
            <SettingsSection title='Policy'>
              <SwitchRow
                label='Allow requests'
                description={
                  settings.allowed
                    ? 'Members can ask for access to workspaces and integrations'
                    : 'New requests and approvals are paused; you can still view history and decline pending requests'
                }
                checked={settings.allowed}
                disabled={settings.updating}
                onCheckedChange={(next) =>
                  settings.update(next).catch((error: Error) => toast.error(error.message))
                }
              />
            </SettingsSection>
          )}
          <ControlBar
            search={
              <SearchField
                variant='quiet'
                label='Search requests'
                placeholder='Search requests…'
                value={list.search}
                onValueChange={list.setSearch}
              />
            }
          >
            <Menu
              label='Filter request status'
              icon='filter'
              options={REQUEST_STATUS_OPTIONS}
              value={list.status}
              onValueChange={(next) =>
                list.setStatus(
                  REQUEST_STATUS_OPTIONS.find((option) => option.value === next)?.value ?? 'pending'
                )
              }
            />
          </ControlBar>
          {list.searching || list.loading ? null : list.error ? (
            <FailureNotice
              title='Unable to load requests'
              message={list.error.message}
              retrying={list.fetching}
              onRetry={list.retry}
            />
          ) : (
            <SettingsList
              title={list.statusLabel ?? 'All requests'}
              empty={emptyTitle(list.query, list.status, list.statusLabel)}
            >
              {list.rows.map((row) => (
                <ActivityRow
                  key={row.id}
                  density='comfortable'
                  title={row.title}
                  detail={row.detail}
                  textMetadata={row.status.label}
                  onOpen={() => void setParams({ 'request-id': row.id }, { history: 'push' })}
                />
              ))}
            </SettingsList>
          )}
          {!list.searching && (list.page > 0 || list.hasMore) && (
            <Pagination
              label='Request pages'
              page={list.page + 1}
              hasNext={list.hasMore}
              disabled={list.fetching}
              onPageChange={(next) => list.setPage(next - 1)}
            />
          )}
        </>
      )}
      {reviewId && (
        <ReviewModal
          key={reviewId}
          organizationId={organizationId}
          requestId={reviewId}
          onClose={() => void setParams({ 'request-id': null })}
        />
      )}
    </>
  )
}
