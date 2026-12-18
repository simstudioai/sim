'use client'

import { Tabs } from '@sim/emcn/tabs'
import { MyRequests } from '@/app/(product)/_components/access-requests/my-requests'
import { ReviewRequests } from '@/app/(product)/_components/access-requests/review-requests'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  type RequestScope,
  useMyRequests,
  useRequestsUrl,
} from '@/app/(product)/_lib/data/requests'

interface RequestsPanelProps {
  /** Where the viewer's own requests are filed: the organization, or one of its workspaces. */
  scope: RequestScope
  /** The organization whose requests the viewer reviews; absent for a viewer who reviews none. */
  reviewOrganizationId?: string
}

/** Every member sees their own requests; the review view exists only for administrators. */
export function RequestsPanel({ scope, reviewOrganizationId }: RequestsPanelProps) {
  const canReview = Boolean(reviewOrganizationId)
  const { setParams, view } = useRequestsUrl(canReview)
  const mine = useMyRequests(scope, view)
  const showCatalog = view === 'catalog' || mine.showCatalog
  const body = (
    <SectionStack>
      {view === 'review' ? (
        reviewOrganizationId && <ReviewRequests organizationId={reviewOrganizationId} />
      ) : (
        <MyRequests scope={scope} view={view} mine={mine} />
      )}
    </SectionStack>
  )
  if (!showCatalog && !canReview) return body
  const views: { id: typeof view; label: string }[] = [
    { id: 'requests', label: 'My requests' },
    ...(showCatalog ? [{ id: 'catalog' as const, label: 'Browse access' }] : []),
    ...(canReview ? [{ id: 'review' as const, label: 'Review requests' }] : []),
  ]
  return (
    <Tabs
      label='Access request views'
      current={view}
      onSelect={(id) => {
        const next = views.find((item) => item.id === id)?.id
        if (next) void setParams({ view: next, page: 0, requestId: null, 'request-id': null })
      }}
      items={views.map((item) => ({ ...item, content: item.id === view ? body : null }))}
    />
  )
}
